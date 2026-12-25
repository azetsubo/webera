// アイコン("[0]"の図案)をPNGで作る
import {deflateSync, crc32} from "node:zlib";
const ART = [
	"................", "................", "................", "................",
	"..##...##...##..", "..#...#..#...#..", "..#...#..#...#..", "..#...#..#...#..",
	"..#...#..#...#..", "..#...#..#...#..", "..#...#..#...#..", "..##...##...##..",
	"................", "................", "................", "................",
];
export function icon(size) {
	const raw = Buffer.alloc((size * 3 + 1) * size);
	for (let y = 0; y < size; ++y) {
		for (let x = 0; x < size; ++x) {
			const on = ART[Math.floor(y * 16 / size)][Math.floor(x * 16 / size)] === "#";
			raw.set(on ? [255, 214, 90] : [20, 22, 26], y * (size * 3 + 1) + 1 + x * 3);
		}
	}
	const chunk = (type, data) => {
		const b = Buffer.alloc(12 + data.length);
		b.writeUInt32BE(data.length, 0);
		b.write(type, 4, "latin1");
		data.copy(b, 8);
		b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
		return b;
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(size, 0);
	head.writeUInt32BE(size, 4);
	head.set([8, 2, 0, 0, 0], 8);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
