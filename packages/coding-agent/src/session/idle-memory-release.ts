/** How long a session stays idle before its JS heap is trimmed. */
export const IDLE_MEMORY_RELEASE_DELAY_MS = 30_000;

/** Timer seam so tests drive time without waiting. */
export interface IdleTimerScheduler {
	set(callback: () => void, delayMs: number): unknown;
	clear(handle: unknown): void;
}

const systemScheduler: IdleTimerScheduler = {
	set(callback, delayMs) {
		const handle = setTimeout(callback, delayMs);
		handle.unref();
		return handle;
	},
	clear(handle) {
		clearTimeout(handle as NodeJS.Timeout);
	},
};

export interface IdleMemoryReleaseOptions {
	/** True while a turn runs or the session owns work that can still produce output. */
	isBusy: () => boolean;
	/** Trims memory; called once per idle stretch. */
	release: () => void;
	delayMs?: number;
	scheduler?: IdleTimerScheduler;
}

/**
 * Trims JS memory once the main session has been idle for a while. The timer is
 * armed when a turn ends and cancelled when work or input arrives; if the session
 * is busy when it fires (background jobs, running subagents) it re-arms instead.
 */
export class IdleMemoryRelease {
	readonly #isBusy: () => boolean;
	readonly #release: () => void;
	readonly #delayMs: number;
	readonly #scheduler: IdleTimerScheduler;
	#handle: unknown;
	#disposed = false;

	constructor(options: IdleMemoryReleaseOptions) {
		this.#isBusy = options.isBusy;
		this.#release = options.release;
		this.#delayMs = options.delayMs ?? IDLE_MEMORY_RELEASE_DELAY_MS;
		this.#scheduler = options.scheduler ?? systemScheduler;
	}

	/** The session became idle: start the countdown. */
	arm(): void {
		if (this.#disposed) return;
		this.cancel();
		this.#handle = this.#scheduler.set(() => this.#onTimer(), this.#delayMs);
	}

	/** A turn started or input arrived. */
	cancel(): void {
		if (this.#handle === undefined) return;
		this.#scheduler.clear(this.#handle);
		this.#handle = undefined;
	}

	dispose(): void {
		this.#disposed = true;
		this.cancel();
	}

	#onTimer(): void {
		this.#handle = undefined;
		if (this.#disposed) return;
		if (this.#isBusy()) {
			this.arm();
			return;
		}
		this.#release();
	}
}
