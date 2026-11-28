// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ResultsMerkle} from "../libraries/ResultsMerkle.sol";

/// @dev Test-only. Exposes the internal library so the cross-language
///      vectors from merkle.rs can be checked directly. Never deployed.
contract ResultsMerkleHarness {
    bytes32[16] private _frontier;
    uint256 public count;

    function nodeHash(bytes32 left, bytes32 right) external pure returns (bytes32) {
        return ResultsMerkle.nodeHash(left, right);
    }

    function zeroHashes() external pure returns (bytes32[16] memory) {
        return ResultsMerkle.zeroHashes();
    }

    function answersHash(bytes calldata answers, bytes calldata timestampsLe) external pure returns (bytes32) {
        return ResultsMerkle.answersHash(answers, timestampsLe);
    }

    function leafHash(
        bytes32 testSession,
        bytes32 candidate,
        uint32 rollNumber,
        string calldata name,
        uint8 questionCount,
        uint8 score,
        bool attempted,
        uint16 timeTaken,
        bytes32 answersHash_
    ) external pure returns (bytes32) {
        return
            ResultsMerkle.leafHash(
                testSession,
                candidate,
                rollNumber,
                bytes(name),
                questionCount,
                score,
                attempted,
                timeTaken,
                answersHash_
            );
    }

    function addressWord(address a) external pure returns (bytes32) {
        return ResultsMerkle.addressWord(a);
    }

    function publishedRoot(bytes32 treeRoot, uint16 count_) external pure returns (bytes32) {
        return ResultsMerkle.publishedRoot(treeRoot, count_);
    }

    function le16(uint16 v) external pure returns (bytes2) {
        return ResultsMerkle.le16(v);
    }

    function le32(uint32 v) external pure returns (bytes4) {
        return ResultsMerkle.le32(v);
    }

    function append(bytes32 leaf) external {
        ResultsMerkle.append(_frontier, count, leaf);
        count += 1;
    }

    /// @dev Appends at an arbitrary claimed count, to reach the capacity
    ///      bound without 65,535 real appends.
    function appendAt(uint256 claimedCount, bytes32 leaf) external {
        ResultsMerkle.append(_frontier, claimedCount, leaf);
    }

    function root() external view returns (bytes32) {
        return ResultsMerkle.root(_frontier, count);
    }

    function verify(
        bytes32 leaf,
        uint256 index,
        bytes32[] calldata proof,
        uint16 count_,
        bytes32 expectedPublishedRoot
    ) external pure returns (bool) {
        return ResultsMerkle.verify(leaf, index, proof, count_, expectedPublishedRoot);
    }
}
