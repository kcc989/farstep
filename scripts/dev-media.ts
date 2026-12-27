/* A small 3D model and a short sound, for the sample project of the dev Api. */

/** A box that turns, as a GLB file. */
export const sampleModel = () => {
  const sides = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ].flatMap((axis) => [axis, axis.map((part) => -part)]);

  const corners = sides.flatMap((normal) => {
    // Two directions along the side, so that its corners run against the clock.
    const across = [normal[1] ?? 0, normal[2] ?? 0, normal[0] ?? 0];

    const up = [0, 1, 2].map(
      (at) =>
        (normal[(at + 1) % 3] ?? 0) * (across[(at + 2) % 3] ?? 0) -
        (normal[(at + 2) % 3] ?? 0) * (across[(at + 1) % 3] ?? 0),
    );

    return [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([a = 0, b = 0]) =>
      normal.map((part, at) => part + a * (across[at] ?? 0) + b * (up[at] ?? 0)),
    );
  });

  const normals = sides.flatMap((normal) => [normal, normal, normal, normal]);
  const order = sides.flatMap((_, side) => [0, 1, 2, 0, 2, 3].map((at) => side * 4 + at));
  const half = Math.SQRT1_2;

  const parts = [
    new Float32Array(corners.flat()),
    new Float32Array(normals.flat()),
    new Uint32Array(order),
    new Float32Array([0, 1, 2, 3, 4]),
    new Float32Array(
      [
        [0, 0, 0, 1],
        [0, half, 0, half],
        [0, 1, 0, 0],
        [0, half, 0, -half],
        [0, 0, 0, -1],
      ].flat(),
    ),
  ];

  let end = 0;

  const bufferViews = parts.map(({ byteLength }) => {
    const byteOffset = end;

    end += byteLength;

    return { buffer: 0, byteOffset, byteLength };
  });

  const floats = 5126;

  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [
      {
        pbrMetallicRoughness: {
          baseColorFactor: [0.85, 0.3, 0.12, 1],
          metallicFactor: 0.1,
          roughnessFactor: 0.45,
        },
      },
    ],
    animations: [
      {
        name: "Turn",
        samplers: [{ input: 3, output: 4 }],
        channels: [{ sampler: 0, target: { node: 0, path: "rotation" } }],
      },
    ],
    buffers: [{ byteLength: end }],
    bufferViews,
    accessors: [
      {
        bufferView: 0,
        componentType: floats,
        count: 24,
        type: "VEC3",
        min: [-1, -1, -1],
        max: [1, 1, 1],
      },
      { bufferView: 1, componentType: floats, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5125, count: 36, type: "SCALAR" },
      { bufferView: 3, componentType: floats, count: 5, type: "SCALAR", min: [0], max: [4] },
      { bufferView: 4, componentType: floats, count: 5, type: "VEC4" },
    ],
  });

  const text = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4));

  const chunk = (kind: string, bytes: Uint8Array) =>
    Buffer.concat([new Uint32Array([bytes.length]), Buffer.from(kind), bytes].map(bytesOf));

  const body = Buffer.concat([
    chunk("JSON", text),
    chunk("BIN\0", Buffer.concat(parts.map(bytesOf))),
  ]);

  return Buffer.concat([
    Buffer.from("glTF"),
    bytesOf(new Uint32Array([2, 12 + body.length])),
    body,
  ]);
};

const bytesOf = ({ buffer, byteLength, byteOffset }: ArrayBufferView) =>
  new Uint8Array(buffer, byteOffset, byteLength);

const RATE = 22_050;

/** Two seconds of a tone that beats and fades, as a WAV file. */
export const sampleSound = () => {
  const samples = Int16Array.from({ length: RATE * 2 }, (_, at) => {
    const time = at / RATE;

    return (
      9000 *
      Math.sin(2 * Math.PI * 330 * time) *
      Math.abs(Math.sin(2 * Math.PI * 2 * time)) *
      Math.exp(-time)
    );
  });

  const head = Buffer.alloc(44);

  head.write("RIFF", 0);
  head.writeUInt32LE(36 + samples.byteLength, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(samples.byteLength, 40);

  return Buffer.concat([head, bytesOf(samples)]);
};
