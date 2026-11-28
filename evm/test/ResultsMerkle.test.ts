import { expect } from "chai";
import { ethers } from "hardhat";
import type { ResultsMerkleHarness } from "../typechain-types";
import * as ref from "./helpers/reference";

/**
 * The cross-language pin.
 *
 * `RUST_VECTORS` were printed by the Solana program. Each test below
 * checks the Solidity library against them directly, so the contract, the
 * Rust program and the browser's `merkleResults.ts` (which pins the same
 * six values) all hash the same bytes to the same result.
 */
describe("ResultsMerkle (cross-language vectors)", () => {
  let h: ResultsMerkleHarness;

  beforeEach(async () => {
    h = (await ethers.deployContract("ResultsMerkleHarness")) as unknown as ResultsMerkleHarness;
  });

  it("the reference implementation reproduces the Rust vectors", () => {
    expect(ref.hex(ref.zeroHashes()[1])).to.equal(ref.RUST_VECTORS.zeroHash1);
    expect(ref.hex(ref.nodeHash(ref.filled(1), ref.filled(2)))).to.equal(ref.RUST_VECTORS.node);
    expect(ref.hex(ref.answersHash(new Uint8Array([0, 1, 2]), [10, 20, 30]))).to.equal(ref.RUST_VECTORS.answers);
    const leaves = [0, 1, 2, 3, 4].map(ref.vectorLeaf);
    expect(ref.hex(ref.naiveRoot(leaves))).to.equal(ref.RUST_VECTORS.root5);
    expect(ref.hex(ref.publishedRootFromLeaves(leaves))).to.equal(ref.RUST_VECTORS.published5);
  });

  it("encodes integers little-endian, as Rust's to_le_bytes", async () => {
    expect(await h.le16(0x1234)).to.equal("0x3412");
    expect(await h.le16(0xffff)).to.equal("0xffff");
    expect(await h.le16(1)).to.equal("0x0100");
    expect(await h.le32(0x12345678)).to.equal("0x78563412");
    expect(await h.le32(21)).to.equal("0x15000000");
    expect(await h.le32(0xffffffff)).to.equal("0xffffffff");
  });

  it("node hashing matches the program byte for byte", async () => {
    expect(await h.nodeHash(ref.hex0x(ref.filled(1)), ref.hex0x(ref.filled(2)))).to.equal(
      `0x${ref.RUST_VECTORS.node}`
    );
  });

  it("empty-subtree roots match the program", async () => {
    const zeros = await h.zeroHashes();
    expect(zeros.length).to.equal(ref.TREE_DEPTH);
    expect(zeros[0]).to.equal(ethers.ZeroHash);
    expect(zeros[1]).to.equal(`0x${ref.RUST_VECTORS.zeroHash1}`);
    const expected = ref.zeroHashes();
    for (let i = 0; i < ref.TREE_DEPTH; i += 1) expect(zeros[i]).to.equal(ref.hex0x(expected[i]));
  });

  it("the answers hash matches the program", async () => {
    // timestamps [10, 20, 30] as u16 LE
    expect(await h.answersHash("0x000102", "0x0a0014001e00")).to.equal(`0x${ref.RUST_VECTORS.answers}`);
  });

  it("a result leaf matches the program", async () => {
    const leaf = await h.leafHash(
      ref.hex0x(ref.filled(3)),
      ref.hex0x(ref.filled(4)),
      21,
      "Alice",
      3,
      2,
      true,
      30,
      `0x${ref.RUST_VECTORS.answers}`
    );
    expect(leaf).to.equal(`0x${ref.RUST_VECTORS.leaf}`);
  });

  it("an address occupies the candidate slot left-padded", async () => {
    const address = "0x00000000000000000000000000000000000000aa";
    expect(await h.addressWord(address)).to.equal(ref.hex0x(ref.addressWord(address)));
    expect(await h.addressWord(address)).to.equal(`0x${"00".repeat(31)}aa`);
  });

  it("the tree root and published root match the program at five leaves", async () => {
    for (let i = 0; i < 5; i += 1) await h.append(ref.hex0x(ref.vectorLeaf(i)));
    const root = await h.root();
    expect(root).to.equal(`0x${ref.RUST_VECTORS.root5}`);
    expect(await h.publishedRoot(root, 5)).to.equal(`0x${ref.RUST_VECTORS.published5}`);
  });

  it("the incremental root matches a naive full tree at every count", async () => {
    const leaves: Uint8Array[] = [];
    expect(await h.root()).to.equal(ref.hex0x(ref.naiveRoot(leaves)));
    for (let i = 0; i < 40; i += 1) {
      const leaf = ref.vectorLeaf(i);
      await h.append(ref.hex0x(leaf));
      leaves.push(leaf);
      expect(await h.root(), `count ${i + 1}`).to.equal(ref.hex0x(ref.naiveRoot(leaves)));
    }
  });

  it("the published root depends on the count", async () => {
    const r = ref.hex0x(ref.filled(9));
    expect(await h.publishedRoot(r, 1)).to.not.equal(await h.publishedRoot(r, 2));
    expect(await h.publishedRoot(r, 0)).to.not.equal(r);
    expect(await h.publishedRoot(r, 7)).to.equal(ref.hex0x(ref.publishedRoot(ref.filled(9), 7)));
  });

  it("refuses to overflow: capacity is 2^16 - 1", async () => {
    await h.appendAt(ref.MAX_LEAVES - 1, ref.hex0x(ref.vectorLeaf(1)));
    await expect(h.appendAt(ref.MAX_LEAVES, ref.hex0x(ref.vectorLeaf(1)))).to.be.revertedWithCustomError(
      h,
      "TreeFull"
    );
  });

  describe("proof verification", () => {
    const leaves = Array.from({ length: 7 }, (_, i) => ref.vectorLeaf(i));
    const root = ref.hex0x(ref.publishedRootFromLeaves(leaves));
    const proofOf = (i: number) => ref.buildProof(leaves, i).map(ref.hex0x);

    it("every leaf proves against the published root", async () => {
      for (let i = 0; i < leaves.length; i += 1) {
        expect(await h.verify(ref.hex0x(leaves[i]), i, proofOf(i), 7, root), `leaf ${i}`).to.equal(true);
      }
    });

    it("a tampered leaf, sibling or index fails", async () => {
      const proof = proofOf(3);
      expect(await h.verify(ref.hex0x(ref.vectorLeaf(99)), 3, proof, 7, root)).to.equal(false);
      expect(await h.verify(ref.hex0x(leaves[3]), 4, proof, 7, root)).to.equal(false);
      expect(await h.verify(ref.hex0x(leaves[3]), 3, [ref.hex0x(ref.filled(9)), ...proof.slice(1)], 7, root)).to.equal(
        false
      );
      expect(await h.verify(ref.hex0x(leaves[3]), 3, proof.slice(0, -1), 7, root)).to.equal(false);
    });

    it("a proof does not carry to a tree of a different size", async () => {
      const eight = [...leaves, ref.vectorLeaf(7)];
      const root8 = ref.hex0x(ref.publishedRootFromLeaves(eight));
      expect(await h.verify(ref.hex0x(leaves[2]), 2, proofOf(2), 8, root8)).to.equal(false);
    });

    it("an index at or beyond the count is refused", async () => {
      expect(await h.verify(ref.hex0x(leaves[0]), 7, proofOf(0), 7, root)).to.equal(false);
    });
  });
});
