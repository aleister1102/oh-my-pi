/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * Attached and produced images as `image` nodes: the bytes go to the blob
 * registry once (the node names them by content address) and the header's
 * pixel size rides along so a terminal can lay the image out before it
 * decodes it. The terminal backend draws images where the terminal supports
 * a graphics protocol; transcript looks fall back to a `[Image: mime]` line.
 */
import type { JSXNode } from "@oh-my-pi/pi-tui";
import { computed, createRoot, effect, type Reactive, read, signal } from "@oh-my-pi/pi-tui/reactive";
import { getBlob, registerBase64Blob } from "@oh-my-pi/pi-tui/native/blobs";
import type { TspImageProps } from "@oh-my-pi/pi-wire";
import { readImageHeaderDimensions } from "../../../utils/image-resize";

/** An image content part (base64 bytes). */
export interface ImagePart {
	readonly type?: "image";
	readonly data: string;
	readonly mimeType: string;
}

/** The message part that owns a base64 payload; ids and sizes are remembered per part and die with it. */
export interface ImageOwner {
	readonly data: string;
	readonly mimeType?: string;
}

interface ImageSource {
	readonly payload: ImageOwner;
	readonly blob: string;
	size?: { readonly w: number; readonly h: number } | null;
}

// Streaming answers rebuild nodes around the same attachments. Keep the
// registered bytes tied to an immutable snapshot in case the owner changes.
const imageSources = new WeakMap<ImageOwner, ImageSource>();

function imageSource(image: ImageOwner): ImageSource {
	const mimeType = image.mimeType ?? "image/png";
	let source = imageSources.get(image);
	if (!source || source.payload.data !== image.data || source.payload.mimeType !== mimeType) {
		const payload = { data: image.data, mimeType };
		source = { payload, blob: registerBase64Blob(payload, mimeType) };
		imageSources.set(image, source);
	}
	return source;
}

/** The blob id of a base64 payload (decoded and hashed once per payload). */
export function imageBlob(image: ImageOwner): string {
	return imageSource(image).blob;
}

/** Pixel size of the image's header, read once per payload. */
export function imageDimensions(image: ImageOwner): { readonly w: number; readonly h: number } | undefined {
	const source = imageSource(image);
	if (source.size === undefined) {
		const bytes = getBlob(source.blob)?.bytes;
		const dims = bytes ? readImageHeaderDimensions(bytes) : undefined;
		source.size = dims ? { w: dims.width, h: dims.height } : null;
	}
	return source.size ?? undefined;
}

/** Props that let a terminal open `filePath` from the image (a click zooms; the menu opens the file). */
export function openableImage(filePath: string | undefined): {
	href?: string;
	actions?: { menu: string[] };
} {
	if (!filePath) return {};
	try {
		return {
			href: Bun.pathToFileURL(filePath).href,
			actions: { menu: ["open"] },
		};
	} catch {
		return {};
	}
}

/** Default maximum width of a transcript image, in terminal columns. */
export const DEFAULT_INLINE_IMAGE_COLUMNS = 100;

/** Default maximum height of a transcript image, in terminal rows. */
export const DEFAULT_INLINE_IMAGE_ROWS = 20;

const inlineImageLimits = signal({ columns: DEFAULT_INLINE_IMAGE_COLUMNS, rows: DEFAULT_INLINE_IMAGE_ROWS });

/** Set the process-wide transcript image limits. */
export const setInlineImageLimits = inlineImageLimits.set;

interface InlineImageBounds {
	readonly maxColumns?: number;
	readonly maxRows?: number;
}

const inlineImageBounds = signal<InlineImageBounds>(resolveBounds(inlineImageLimits.peek(), undefined));
let stopFollowing: (() => void) | undefined;

function resolveBounds(
	limits: { readonly columns: number; readonly rows: number },
	viewportRows: number | undefined,
): InlineImageBounds {
	const viewportLimit = Math.floor((viewportRows ?? 0) * 0.6);
	const { columns, rows } = limits;
	const maxRows = rows > 0 ? (viewportLimit > 0 ? Math.min(rows, viewportLimit) : rows) : viewportLimit || undefined;
	return { maxColumns: columns > 0 ? columns : undefined, maxRows };
}

/** Follow the active shell's viewport and image settings for all transcript views it draws. */
export function followInlineImageLimits(viewportRows: () => number | undefined): () => void {
	stopFollowing?.();
	const stop = createRoot(dispose => {
		effect(() => {
			const next = resolveBounds(inlineImageLimits(), viewportRows());
			const current = inlineImageBounds.peek();
			if (next.maxColumns !== current.maxColumns || next.maxRows !== current.maxRows) inlineImageBounds.set(next);
		});
		return dispose;
	});
	stopFollowing = stop;
	return () => {
		if (stopFollowing !== stop) return;
		stopFollowing = undefined;
		stop();
		inlineImageBounds.set(resolveBounds(inlineImageLimits.peek(), undefined));
	};
}

const inlineImageMax = computed<TspImageProps["max"]>(() => {
	const { maxColumns, maxRows } = inlineImageBounds();
	return {
		w: maxColumns === undefined ? undefined : `${maxColumns}ch`,
		h: maxRows === undefined ? undefined : `${maxRows}lines`,
	};
});

/** Terminal-only bounds, keeping native blob images at their natural size. */
export function inlineImageTerm(facts?: Readonly<Record<string, unknown>>): () => Readonly<Record<string, unknown>> {
	return () => ({ ...facts, max: inlineImageMax() });
}

function inlineMediaMax(): TspImageProps["max"] {
	const { maxRows: rows } = inlineImageBounds();
	return rows === undefined ? undefined : { h: `${rows}lines` };
}

/** A file preview, for callers whose native host supports `media`. */
export function InlineMedia(props: { readonly path: Reactive<string>; readonly nodeKey: string }): JSXNode {
	return <media key={props.nodeKey} path={props.path} max={inlineMediaMax} />;
}

/** An `image` node for a base64 payload. */
export function ImageNode(props: {
	readonly image: ImagePart;
	readonly nodeKey?: string;
	readonly alt?: string;
	readonly title?: string;
	/** The file the image opens (undefined: not openable). */
	readonly path?: Reactive<string | undefined>;
	/** Terminal-only look facts. */
	readonly term?: Readonly<Record<string, unknown>>;
}): JSXNode {
	const blob = imageBlob(props.image);
	const size = imageDimensions(props.image);
	return (
		<image
			key={props.nodeKey}
			blob={blob}
			w={size?.w}
			h={size?.h}
			alt={props.alt}
			title={props.title}
			href={() => openableImage(read(props.path)).href}
			actions={() => openableImage(read(props.path)).actions}
			term={inlineImageTerm(props.term)}
		/>
	);
}
