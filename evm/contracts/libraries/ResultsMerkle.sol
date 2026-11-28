// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title ResultsMerkle
/// @notice The append-only results tree, byte-for-byte the tree
///         `programs/decexam/src/merkle.rs` builds.
/// @dev SHA-256 throughout (the 0x02 precompile), little-endian integers
///      and the same domain tags, so a leaf, a node and a root hash to the
///      same 32 bytes here, in the Rust program and in
///      `app/web/src/merkleResults.ts`. The cross-language vectors in
///      `test/ResultsMerkle.test.ts` pin that.
///
///      Incremental, in the style of the Ethereum deposit contract: a
///      `TREE_DEPTH`-entry frontier is enough to append and to compute the
///      root, so the leaves themselves are never stored.
library ResultsMerkle {
    uint256 internal constant TREE_DEPTH = 16;

    /// @dev 2^16 - 1, not 2^16: the frontier has only TREE_DEPTH slots, so
    ///      the append that would carry past the top has nowhere to land.
    uint256 internal constant MAX_LEAVES = (1 << TREE_DEPTH) - 1;

    /// @dev Domain bytes. Without them a 64-byte leaf preimage could be
    ///      presented as an internal node, or the reverse.
    bytes1 internal constant LEAF_TAG = 0x00;
    bytes1 internal constant NODE_TAG = 0x01;
    bytes1 internal constant ROOT_TAG = 0x02;

    bytes internal constant ANSWERS_DOMAIN = "DECEXAM_ANS_V2";

    /// @dev The tree already holds MAX_LEAVES leaves.
    error TreeFull();

    /* ------------------------------------------------------------------ */
    /* Little-endian encoding (Rust's `to_le_bytes`)                       */
    /* ------------------------------------------------------------------ */

    function le16(uint16 v) internal pure returns (bytes2) {
        return bytes2((v << 8) | (v >> 8));
    }

    function le32(uint32 v) internal pure returns (bytes4) {
        return
            bytes4(((v & 0x000000ff) << 24) | ((v & 0x0000ff00) << 8) | ((v & 0x00ff0000) >> 8) | (v >> 24));
    }

    /* ------------------------------------------------------------------ */
    /* Hashing                                                             */
    /* ------------------------------------------------------------------ */

    /// @dev sha256(0x01 || left || right)
    function nodeHash(bytes32 left, bytes32 right) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(NODE_TAG, left, right));
    }

    /// @dev `zeros[h]` is the root of an empty subtree of height `h`.
    function zeroHashes() internal pure returns (bytes32[TREE_DEPTH] memory zeros) {
        for (uint256 h = 1; h < TREE_DEPTH; ++h) {
            zeros[h] = nodeHash(zeros[h - 1], zeros[h - 1]);
        }
    }

    /// @dev sha256("DECEXAM_ANS_V2" || answers || timestamps as u16 LE).
    /// @param timestampsLe the timestamps already packed two bytes each,
    ///        little-endian, which is how DecExam stores them.
    function answersHash(bytes memory answers, bytes memory timestampsLe) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(ANSWERS_DOMAIN, answers, timestampsLe));
    }

    /// @dev Everything a result commits to: 138 bytes, hashed into one leaf.
    ///
    ///      0x00 || test_session(32) || candidate(32) || roll u32 LE ||
    ///      sha256(name) || question_count || score || attempted ||
    ///      time_taken u16 LE || answers_hash
    ///
    ///      `candidate` is the 32-byte slot a Solana pubkey occupied; an
    ///      EVM address goes in left-padded with zeros (see `addressWord`).
    function leafHash(
        bytes32 testSession,
        bytes32 candidate,
        uint32 rollNumber,
        bytes memory name,
        uint8 questionCount,
        uint8 score,
        bool attempted,
        uint16 timeTaken,
        bytes32 answersHash_
    ) internal pure returns (bytes32) {
        return
            sha256(
                abi.encodePacked(
                    LEAF_TAG,
                    testSession,
                    candidate,
                    le32(rollNumber),
                    sha256(name),
                    questionCount,
                    score,
                    attempted ? bytes1(0x01) : bytes1(0x00),
                    le16(timeTaken),
                    answersHash_
                )
            );
    }

    /// @dev An address as the 32-byte candidate field: 12 zero bytes, then
    ///      the 20 address bytes.
    function addressWord(address a) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    /// @dev What the session stores: sha256(0x02 || tree_root || count u16 LE).
    ///      The count is mixed in so a root cannot be reinterpreted as the
    ///      root of a tree with a different number of leaves.
    function publishedRoot(bytes32 treeRoot, uint16 count) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(ROOT_TAG, treeRoot, le16(count)));
    }

    /* ------------------------------------------------------------------ */
    /* The frontier                                                        */
    /* ------------------------------------------------------------------ */

    /// @notice Appends one leaf. `count` is the number of leaves before it.
    function append(bytes32[TREE_DEPTH] storage frontier, uint256 count, bytes32 leaf) internal {
        if (count >= MAX_LEAVES) revert TreeFull();
        bytes32 node = leaf;
        uint256 size = count + 1;
        for (uint256 level = 0; level < TREE_DEPTH; ++level) {
            if (size & 1 == 1) {
                frontier[level] = node;
                return;
            }
            node = nodeHash(frontier[level], node);
            size >>= 1;
        }
        revert TreeFull();
    }

    /// @notice The tree root for a frontier holding `count` leaves, the
    ///         rest of the tree empty.
    function root(bytes32[TREE_DEPTH] storage frontier, uint256 count) internal view returns (bytes32 node) {
        bytes32[TREE_DEPTH] memory zeros = zeroHashes();
        uint256 size = count;
        for (uint256 h = 0; h < TREE_DEPTH; ++h) {
            if (size & 1 == 1) {
                node = nodeHash(frontier[h], node);
            } else {
                node = nodeHash(node, zeros[h]);
            }
            size >>= 1;
        }
    }

    /// @notice Recomputes the published root from a leaf and its
    ///         TREE_DEPTH siblings (bottom-up) and compares.
    /// @dev Mirrors `verifyProof` in merkleResults.ts, including the
    ///      refusal of an index at or beyond `count`.
    function verify(
        bytes32 leaf,
        uint256 index,
        bytes32[] calldata proof,
        uint16 count,
        bytes32 expectedPublishedRoot
    ) internal pure returns (bool) {
        if (index >= count) return false;
        if (proof.length != TREE_DEPTH) return false;
        bytes32 node = leaf;
        uint256 at = index;
        for (uint256 i = 0; i < TREE_DEPTH; ++i) {
            node = at & 1 == 0 ? nodeHash(node, proof[i]) : nodeHash(proof[i], node);
            at >>= 1;
        }
        return publishedRoot(node, count) == expectedPublishedRoot;
    }
}
