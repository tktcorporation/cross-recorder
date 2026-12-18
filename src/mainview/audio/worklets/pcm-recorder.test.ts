import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./pcm-recorder.worklet.js", import.meta.url), "utf8");

interface Processor {
  port: { onmessage(event: { data: string }): void };
  process(inputs: Float32Array[][]): boolean;
}

function createProcessor(channelCount: number) {
  const output: (ArrayBuffer | "finished")[] = [];
  let processor!: Processor;
  runInNewContext(source, {
    AudioWorkletProcessor: class {
      port = { postMessage: (data: ArrayBuffer | "finished") => output.push(data) };
    },
    registerProcessor: (_name: string, Constructor: new (options: object) => Processor) => {
      processor = new Constructor({ processorOptions: { channelCount } });
    },
  });
  return { processor, output };
}

describe("pcm-recorder worklet", () => {
  it.each([1, 2])("returns even very short recordings without padding (%i channels)", (channels) => {
    const { processor, output } = createProcessor(channels);
    const input = [Float32Array.of(1, -1), Float32Array.of(0, 1)].slice(0, channels);
    processor.process([input]);
    processor.port.onmessage({ data: "finish" });
    processor.port.onmessage({ data: "finish" });
    expect(processor.process([input])).toBe(false);
    expect(output).toHaveLength(2);
    expect(output[1]).toBe("finished");
    expect([...new Int16Array(output[0] as ArrayBuffer)]).toEqual(
      channels === 1 ? [32767, -32767] : [32767, 0, -32767, 32767],
    );
  });

  it.each([0, 128])("flushes only actual frames beyond a full chunk (%i extra)", (extra) => {
    const { processor, output } = createProcessor(1);
    processor.process([[new Float32Array(4096 + extra)]]);
    processor.port.onmessage({ data: "finish" });
    expect(output.map((entry) => entry === "finished" ? entry : entry.byteLength))
      .toEqual(extra ? [8192, 256, "finished"] : [8192, "finished"]);
  });
});
