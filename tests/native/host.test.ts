import assert from "node:assert/strict";
import test from "node:test";

import {
    MissingPhoenixHostExperimentError,
    MissingPhoenixHostTableError,
    patchPhoenixHost
} from "../../src/native/host.ts";

const encoder = new TextEncoder();
const textOffset = 0x200;
const constantsOffset = 0x300;
const dataOffset = 0x400;
const functionStartsOffset = 0x500;
const textAddress = 0x1200;
const constantsAddress = 0x1300;
const dataAddress = 0x2000;

type FixtureExperiment = {
    name: string;
    table?: boolean;
};

function writeName(bytes: Uint8Array, offset: number, name: string) {
    bytes.set(encoder.encode(name), offset);
}

function writeSegment(
    data: DataView,
    bytes: Uint8Array,
    offset: number,
    name: string,
    address: number,
    fileOffset: number,
    size: number,
    protection: number,
    sectionCount: number
) {
    data.setUint32(offset, 0x19, true);
    data.setUint32(offset + 4, 72 + sectionCount * 80, true);
    writeName(bytes, offset + 8, name);
    data.setBigUint64(offset + 24, BigInt(address), true);
    data.setBigUint64(offset + 32, BigInt(size), true);
    data.setBigUint64(offset + 40, BigInt(fileOffset), true);
    data.setBigUint64(offset + 48, BigInt(size), true);
    data.setUint32(offset + 56, 7, true);
    data.setUint32(offset + 60, protection, true);
    data.setUint32(offset + 64, sectionCount, true);
}

function writeSection(
    data: DataView,
    bytes: Uint8Array,
    offset: number,
    section: string,
    segment: string,
    address: number,
    fileOffset: number,
    size: number,
    flags: number
) {
    writeName(bytes, offset, section);
    writeName(bytes, offset + 16, segment);
    data.setBigUint64(offset + 32, BigInt(address), true);
    data.setBigUint64(offset + 40, BigInt(size), true);
    data.setUint32(offset + 48, fileOffset, true);
    data.setUint32(offset + 64, flags, true);
}

function uleb128(value: number) {
    const encoded: number[] = [];
    do {
        let byte = value & 0x7f;
        value = Math.floor(value / 128);
        if (value) {
            byte |= 0x80;
        }
        encoded.push(byte);
    } while (value);
    return encoded;
}

function hostFixture(experiments: FixtureExperiment[]) {
    const bytes = new Uint8Array(functionStartsOffset + 0x10);
    const data = new DataView(bytes.buffer);

    data.setUint32(0, 0xfeedfacf, true);
    data.setUint32(4, 0x01000007, true);
    data.setUint32(8, 3, true);
    data.setUint32(12, 6, true);
    data.setUint32(16, 3, true);
    data.setUint32(20, 320, true);

    writeSegment(data, bytes, 32, "__TEXT", 0x1000, 0, constantsOffset + 0x100, 5, 2);
    writeSection(data, bytes, 104, "__text", "__TEXT", textAddress, textOffset, 0x100, 0x80000400);
    writeSection(data, bytes, 184, "__const", "__TEXT", constantsAddress, constantsOffset, 0x100, 0);
    writeSegment(data, bytes, 264, "__DATA", dataAddress, dataOffset, 0x100, 3, 0);
    data.setUint32(336, 0x26, true);
    data.setUint32(340, 16, true);
    data.setUint32(344, functionStartsOffset, true);
    data.setUint32(348, 0x10, true);

    bytes.fill(0xcc, textOffset, constantsOffset);
    const functionStarts: number[] = [];
    let tableCount = 0;
    experiments.forEach((experiment, index) => {
        const name = encoder.encode(experiment.name);
        const stringAddress = constantsAddress + index * 0x40;
        bytes.set(name, constantsOffset + index * 0x40);
        if (!experiment.table) {
            return;
        }

        const evaluatorOffset = tableCount * 0x10;
        const slotAddress = dataAddress + tableCount * 0x10;
        const instruction = textOffset + evaluatorOffset;
        bytes.set([0x48, 0x8d, 0x05], instruction);
        data.setInt32(instruction + 3, slotAddress - (textAddress + evaluatorOffset + 7), true);
        data.setBigUint64(dataOffset + tableCount * 0x10, BigInt(stringAddress), true);
        data.setUint32(dataOffset + tableCount * 0x10 + 8, name.length, true);
        functionStarts.push(...uleb128(tableCount === 0 ? textOffset : 0x10));
        tableCount++;
    });
    bytes.set([...functionStarts, 0], functionStartsOffset);
    return bytes;
}

test("patches every present experiment variant and reports evaluators", () => {
    const present = ["2026-11-phoenix-app-access", "2026-12-phoenix-app-access"];
    const bytes = hostFixture(present.map(name => ({ name, table: true })));

    const report = patchPhoenixHost(bytes, "x86_64");

    assert.deepEqual(report, {
        offsets: [textOffset, textOffset + 0x10],
        length: 3,
        experiments: present,
        evaluatorCount: 2
    });
    for (const offset of report.offsets) {
        assert.deepEqual([...bytes.subarray(offset, offset + report.length)], [0xb0, 0x01, 0xc3]);
    }
});

test("rejects a present experiment with a missing table", () => {
    const bytes = hostFixture([
        { name: "2026-11-phoenix-app-access", table: true },
        { name: "2026-12-phoenix-app-access" }
    ]);
    const original = bytes.slice();

    assert.throws(
        () => patchPhoenixHost(bytes, "x86_64"),
        error => {
            assert.ok(error instanceof MissingPhoenixHostTableError);
            assert.ok(!(error instanceof MissingPhoenixHostExperimentError));
            assert.match(error.message, /2026-12-phoenix-app-access/);
            return true;
        }
    );
    assert.deepEqual(bytes, original);
});

test("ignores shorter experiment prefixes when only the desktop variant is present", () => {
    const bytes = hostFixture([{ name: "2026-12-phoenix-app-access-desktop", table: true }]);

    const report = patchPhoenixHost(bytes, "x86_64");

    assert.deepEqual(report, {
        offsets: [textOffset],
        length: 3,
        experiments: ["2026-12-phoenix-app-access-desktop"],
        evaluatorCount: 1
    });
    assert.deepEqual([...bytes.subarray(textOffset, textOffset + report.length)], [0xb0, 0x01, 0xc3]);
});

test("rejects hosts without any Phoenix experiment", () => {
    const bytes = hostFixture([]);

    assert.throws(() => patchPhoenixHost(bytes, "x86_64"), MissingPhoenixHostExperimentError);
});
