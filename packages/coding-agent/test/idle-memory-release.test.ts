import { describe, expect, it } from "bun:test";
import { IDLE_MEMORY_RELEASE_DELAY_MS, IdleMemoryRelease } from "../src/session/idle-memory-release";

class FakeScheduler {
	#now = 0;
	#nextId = 1;
	#timers = new Map<number, { at: number; callback: () => void }>();

	set(callback: () => void, delayMs: number): number {
		const id = this.#nextId++;
		this.#timers.set(id, { at: this.#now + delayMs, callback });
		return id;
	}

	clear(handle: unknown): void {
		this.#timers.delete(handle as number);
	}

	advance(ms: number): void {
		const target = this.#now + ms;
		for (;;) {
			const due = [...this.#timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
			if (!due) break;
			this.#timers.delete(due[0]);
			this.#now = due[1].at;
			due[1].callback();
		}
		this.#now = target;
	}
}

function setup(isBusy: () => boolean = () => false) {
	const scheduler = new FakeScheduler();
	let releases = 0;
	const idle = new IdleMemoryRelease({ isBusy, release: () => releases++, scheduler });
	return { scheduler, idle, releases: () => releases };
}

describe("IdleMemoryRelease", () => {
	it("releases once after the idle delay", () => {
		const { scheduler, idle, releases } = setup();
		idle.arm();
		scheduler.advance(IDLE_MEMORY_RELEASE_DELAY_MS - 1);
		expect(releases()).toBe(0);
		scheduler.advance(1);
		expect(releases()).toBe(1);
		scheduler.advance(IDLE_MEMORY_RELEASE_DELAY_MS * 3);
		expect(releases()).toBe(1);
	});

	it("does not release when a turn starts first", () => {
		const { scheduler, idle, releases } = setup();
		idle.arm();
		scheduler.advance(10_000);
		idle.cancel();
		scheduler.advance(IDLE_MEMORY_RELEASE_DELAY_MS * 2);
		expect(releases()).toBe(0);
	});

	it("restarts the countdown when armed again", () => {
		const { scheduler, idle, releases } = setup();
		idle.arm();
		scheduler.advance(20_000);
		idle.arm();
		scheduler.advance(20_000);
		expect(releases()).toBe(0);
		scheduler.advance(10_000);
		expect(releases()).toBe(1);
	});

	it("waits while background work is active and releases after it ends", () => {
		let busy = true;
		const { scheduler, idle, releases } = setup(() => busy);
		idle.arm();
		scheduler.advance(IDLE_MEMORY_RELEASE_DELAY_MS * 3);
		expect(releases()).toBe(0);
		busy = false;
		scheduler.advance(IDLE_MEMORY_RELEASE_DELAY_MS);
		expect(releases()).toBe(1);
	});

	it("fires nothing after dispose", () => {
		const { scheduler, idle, releases } = setup();
		idle.arm();
		idle.dispose();
		scheduler.advance(IDLE_MEMORY_RELEASE_DELAY_MS * 2);
		idle.arm();
		scheduler.advance(IDLE_MEMORY_RELEASE_DELAY_MS * 2);
		expect(releases()).toBe(0);
	});
});
