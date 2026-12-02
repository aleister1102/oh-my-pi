/**
 * Content-addressed blobs (image bytes) shared by both backends.
 *
 * A program registers bytes once and puts the returned id (the sha256 hex of
 * the bytes, as Tern names blobs) in an `image` node's `blob` prop or an
 * editor decoration. The native backend uploads each blob a terminal does not
 * hold before or alongside the frame that first references it; the terminal
 * backend reads the bytes back by id.
 *
 * A host that keeps blobs on disk installs {@link BlobFiles} ({@link setBlobFiles}):
 * a terminal that reads images from files (kitty `t=f`) is then sent paths
 * instead of the bytes.
 *
 * Two kinds of blob exist. Bytes registered with {@link registerBlob} are held
 * until {@link releaseBlob} (small, program-made pictures). Images that already
 * live as base64 in a message are registered with {@link registerBase64Blob}:
 * only a weak link to that message is kept, and the decoded bytes sit in a
 * byte-limited LRU and are decoded again on demand after eviction.
 */
import { LRUCache } from "@oh-my-pi/pi-utils/lru";

/** A registered blob. */
export interface BlobEntry {
	readonly bytes: Uint8Array;
	readonly mime: string;
}

/** Files holding blob bytes, for terminals that read images from disk. */
export interface BlobFiles {
	/**
	 * The canonical path (no symlinks) of a regular file holding exactly `bytes`, whose content
	 * address ({@link blobId}) is `id`: an existing one, or one written now. Null when none can be had.
	 */
	file(id: string, bytes: Uint8Array, mime: string): Promise<string | null>;
}

let files: BlobFiles | null = null;

/** The object that owns a base64 payload; the blob lives as long as it does. */
export interface Base64Owner {
	readonly data: string;
}

interface LazyRecord {
	/** Every owner registered with this id; the blob lives while any is alive. */
	owners: WeakRef<Base64Owner>[];
	readonly mime: string;
	readonly decode: (data: string) => Uint8Array;
}

/** Decoded bytes kept for lazily registered blobs. */
const DECODED_LIMIT_BYTES = 32 * 1024 * 1024;

const pinned = new Map<string, BlobEntry>();
const lazy = new Map<string, LazyRecord>();
const decoded = new LRUCache<string, BlobEntry>({
	maxSize: DECODED_LIMIT_BYTES,
	sizeCalculation: entry => Math.max(1, entry.bytes.byteLength),
});
// An owner is hashed once; a re-render of the same message finds its id here.
const idsByOwner = new WeakMap<Base64Owner, string>();
// Prunes the owners of an id that were collected; the record and its bytes go once none is left.
const ownerGone = new FinalizationRegistry<string>(id => {
	const record = lazy.get(id);
	if (!record) return;
	record.owners = record.owners.filter(ref => ref.deref() !== undefined);
	if (record.owners.length === 0) {
		lazy.delete(id);
		decoded.delete(id);
	}
});

function decodeBase64(data: string): Uint8Array {
	return Buffer.from(data, "base64");
}

/** The content address of `bytes`: their sha256, hex. */
export function blobId(bytes: Uint8Array): string {
	return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/** Register `bytes` and return their content address. Registering the same bytes again is a no-op. */
export function registerBlob(bytes: Uint8Array, mime: string): string {
	const id = blobId(bytes);
	if (!pinned.has(id)) pinned.set(id, { bytes, mime });
	return id;
}

/**
 * Register the image in `owner.data` (base64) and return its content address.
 * The payload is decoded and hashed once per owner; later calls, and later
 * `getBlob` calls after the bytes were evicted, reuse the id or decode again
 * from the owner while it is alive.
 */
export function registerBase64Blob(
	owner: Base64Owner,
	mime: string,
	decode: (data: string) => Uint8Array = decodeBase64,
): string {
	const known = idsByOwner.get(owner);
	if (known !== undefined) return known;
	const bytes = decode(owner.data);
	const id = blobId(bytes);
	idsByOwner.set(owner, id);
	const record = lazy.get(id);
	if (record) record.owners.push(new WeakRef(owner));
	else lazy.set(id, { owners: [new WeakRef(owner)], mime, decode });
	ownerGone.register(owner, id);
	decoded.set(id, { bytes, mime });
	return id;
}

/** Install (or with null remove) where blob bytes live as files. */
export function setBlobFiles(next: BlobFiles | null): void {
	files = next;
}

/** The installed {@link BlobFiles}, if any. */
export function blobFiles(): BlobFiles | null {
	return files;
}

/** The bytes registered under `id`, if any. */
export function getBlob(id: string): BlobEntry | undefined {
	const held = pinned.get(id) ?? decoded.get(id);
	if (held) return held;
	const record = lazy.get(id);
	const owner = record?.owners.find(ref => ref.deref() !== undefined)?.deref();
	if (!record || !owner) return undefined;
	const entry = { bytes: record.decode(owner.data), mime: record.mime };
	decoded.set(id, entry);
	return entry;
}

/** Forget the bytes registered with {@link registerBlob} (a terminal that loses the blob can no longer get it back). */
export function releaseBlob(id: string): void {
	pinned.delete(id);
}
