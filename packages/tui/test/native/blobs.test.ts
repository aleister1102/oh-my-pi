import { describe, expect, it } from "bun:test";
import { getBlob, registerBase64Blob } from "@oh-my-pi/pi-tui/native/blobs";

const MIB = 1024 * 1024;

function filled(byte: number, length: number): Uint8Array {
	return new Uint8Array(length).fill(byte);
}

/** A decode that counts calls; `data` names the byte value and length. */
function countingDecode() {
	const calls: string[] = [];
	const decode = (data: string): Uint8Array => {
		calls.push(data);
		const [byte, mib] = data.split(":").map(Number);
		return filled(byte ?? 0, (mib ?? 1) * MIB);
	};
	return { calls, decode };
}

describe("lazy base64 blobs", () => {
	it("decodes an owner once however often it is registered", () => {
		const { calls, decode } = countingDecode();
		const owner = { data: "7:1" };
		const first = registerBase64Blob(owner, "image/png", decode);
		const second = registerBase64Blob(owner, "image/png", decode);
		expect(second).toBe(first);
		expect(calls).toEqual(["7:1"]);
		expect(getBlob(first)?.mime).toBe("image/png");
	});

	it("serves a blob evicted by the byte limit again with identical bytes", () => {
		const { calls, decode } = countingDecode();
		// Held so the owners stay alive, as live messages do.
		const owners = [{ data: "11:12" }, { data: "12:12" }, { data: "13:12" }];
		const ids = owners.map(owner => registerBase64Blob(owner, "image/png", decode));
		expect(calls).toHaveLength(3);

		const again = getBlob(ids[0] as string);
		expect(again?.bytes).toEqual(filled(11, 12 * MIB));
		expect(calls).toHaveLength(4);
		expect(owners).toHaveLength(3);
	});
});

describe("owners with equal content", () => {
	it("share an id and each is served after the other's bytes were evicted", () => {
		const { decode } = countingDecode();
		const a = { data: "21:1" };
		const b = { data: "21:1" };
		const idA = registerBase64Blob(a, "image/png", decode);
		const idB = registerBase64Blob(b, "image/png", decode);
		expect(idB).toBe(idA);
		// Push the shared bytes out of the LRU.
		for (const data of ["31:12", "32:12", "33:12"]) registerBase64Blob({ data }, "image/png", decode);
		expect(getBlob(idA)?.bytes).toEqual(filled(21, MIB));
		expect(registerBase64Blob(b, "image/png", decode)).toBe(idA);
	});
});
