const strict = new TextDecoder("utf-8", {fatal: true});
const sjis = new TextDecoder("shift_jis");
/** BOM、UTF-8、Shift_JISの順に判定する */
export function decodeText(data: Uint8Array<ArrayBuffer>): string {
	if (data[0] === 0xFF && data[1] === 0xFE) { return new TextDecoder("utf-16le").decode(data); }
	if (data[0] === 0xFE && data[1] === 0xFF) { return new TextDecoder("utf-16be").decode(data); }
	try { return strict.decode(data); } catch { return sjis.decode(data); }
}
