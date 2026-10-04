//! An append-only Merkle tree of exam results, built on chain as scores
//! are computed.
//!
//! The root is what replaces a `Certificate` account per student. One
//! 32-byte field on the session covers any number of candidates, and a
//! certificate becomes a file plus a proof -- which is why ~0.11 SOL of
//! permanently unrecoverable rent per hundred students disappears.
//!
//! The tree is built by the program, never submitted by the authority.
//! `score_submission_v2` appends each leaf as it computes the score, so
//! the root covers exactly the scores the program produced. An authority
//! that could hand in a finished root could hand in a different one.
//!
//! Incremental, in the style of the Ethereum deposit contract: a
//! `TREE_DEPTH`-entry frontier is enough to append and to compute the
//! root, so the accumulator never stores the leaves themselves.

use anchor_lang::prelude::*;
use solana_program::hash::hash; // SHA256

/// Depth 16, holding `MAX_LEAVES` results. A deeper tree costs a hash
/// per level on every append for capacity no exam will use.
pub const TREE_DEPTH: usize = 16;

/// 2^16 - 1 = 65,535, not 2^16.
///
/// The frontier only has `TREE_DEPTH` slots, so the append that would
/// carry all the way past the top has nowhere to put its node -- the
/// same off-by-one the Ethereum deposit contract caps at
/// `2**DEPTH - 1`. It lands exactly on `u16::MAX`, which is also what
/// `TestSessionV2.results_count` can hold, so the two limits agree.
pub const MAX_LEAVES: u32 = (1 << TREE_DEPTH) - 1;

/// Domain bytes. Without them a 64-byte leaf preimage could be presented
/// as an internal node (or the reverse), which is the standard
/// second-preimage attack on a Merkle tree: an attacker shows a proof
/// whose "leaf" is really a node, and the verifier cannot tell.
pub const LEAF_TAG: u8 = 0x00;
pub const NODE_TAG: u8 = 0x01;
pub const ROOT_TAG: u8 = 0x02;

pub fn node_hash(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    let mut buf = [0u8; 65];
    buf[0] = NODE_TAG;
    buf[1..33].copy_from_slice(left);
    buf[33..65].copy_from_slice(right);
    hash(&buf).to_bytes()
}

/// Roots of empty subtrees, `zeros[h]` being the root of an empty subtree
/// of height `h`. Sixteen hashes, recomputed per call -- cheaper than
/// storing 512 bytes on an account to avoid them.
pub fn zero_hashes() -> [[u8; 32]; TREE_DEPTH] {
    let mut zeros = [[0u8; 32]; TREE_DEPTH];
    for h in 1..TREE_DEPTH {
        zeros[h] = node_hash(&zeros[h - 1], &zeros[h - 1]);
    }
    zeros
}

/// Appends one leaf to the frontier. `count` is the number of leaves
/// *before* this one.
///
/// Returns an error only when the tree is full, which at depth 16 means
/// a single exam with more than 65,536 candidates.
pub fn append(
    frontier: &mut [[u8; 32]; TREE_DEPTH],
    count: u32,
    leaf: [u8; 32],
) -> std::result::Result<(), ()> {
    if count >= MAX_LEAVES {
        return Err(());
    }
    let mut node = leaf;
    let mut size = count + 1;
    for level in frontier.iter_mut().take(TREE_DEPTH) {
        if size & 1 == 1 {
            *level = node;
            return Ok(());
        }
        node = node_hash(level, &node);
        size >>= 1;
    }
    Err(())
}

/// The tree root for a frontier holding `count` leaves, with the rest of
/// the tree empty.
pub fn root(frontier: &[[u8; 32]; TREE_DEPTH], count: u32) -> [u8; 32] {
    let zeros = zero_hashes();
    let mut node = [0u8; 32];
    let mut size = count;
    for h in 0..TREE_DEPTH {
        if size & 1 == 1 {
            node = node_hash(&frontier[h], &node);
        } else {
            node = node_hash(&node, &zeros[h]);
        }
        size >>= 1;
    }
    node
}

/// What gets written to the session.
///
/// The count is mixed in so a root cannot be reinterpreted as the root of
/// a tree with a different number of leaves -- without it, a tree padded
/// with empty subtrees has the same root at several counts, and
/// `results_count` would be an unverified claim sitting beside it.
pub fn published_root(tree_root: &[u8; 32], count: u16) -> [u8; 32] {
    let mut buf = [0u8; 35];
    buf[0] = ROOT_TAG;
    buf[1..33].copy_from_slice(tree_root);
    buf[33..35].copy_from_slice(&count.to_le_bytes());
    hash(&buf).to_bytes()
}

/// Everything a result commits to. 138 bytes, hashed into one leaf.
///
/// `test_session` is in every leaf so a proof cannot be replayed against
/// another exam. `answers_hash` binds the paper itself, which is what
/// lets a certificate holder recompute their own score from the key that
/// stays on chain -- the thing that replaces "anyone can read every
/// submission" once submissions are closed.
pub struct ResultLeaf<'a> {
    pub test_session: Pubkey,
    pub candidate: Pubkey,
    pub roll_number: u32,
    pub name: &'a str,
    pub question_count: u8,
    pub score: u8,
    pub attempted: bool,
    pub time_taken: u16,
    pub answers: &'a [u8],
    pub timestamps: &'a [u16],
}

/// Binds the paper: the answers and when each arrived.
pub fn answers_hash(answers: &[u8], timestamps: &[u16]) -> [u8; 32] {
    let mut buf = Vec::with_capacity(14 + answers.len() + timestamps.len() * 2);
    buf.extend_from_slice(b"DECEXAM_ANS_V2");
    buf.extend_from_slice(answers);
    for t in timestamps {
        buf.extend_from_slice(&t.to_le_bytes());
    }
    hash(&buf).to_bytes()
}

impl ResultLeaf<'_> {
    pub fn hash(&self) -> [u8; 32] {
        let mut buf = Vec::with_capacity(138);
        buf.push(LEAF_TAG);
        buf.extend_from_slice(self.test_session.as_ref());
        buf.extend_from_slice(self.candidate.as_ref());
        buf.extend_from_slice(&self.roll_number.to_le_bytes());
        buf.extend_from_slice(&hash(self.name.as_bytes()).to_bytes());
        buf.push(self.question_count);
        buf.push(self.score);
        buf.push(u8::from(self.attempted));
        buf.extend_from_slice(&self.time_taken.to_le_bytes());
        buf.extend_from_slice(&answers_hash(self.answers, self.timestamps));
        hash(&buf).to_bytes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "prints the cross-language vectors; run with --ignored --nocapture"]
    fn print_vectors() {
        let hex = |b: &[u8; 32]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        println!("ZERO1 {}", hex(&zero_hashes()[1]));
        println!("NODE  {}", hex(&node_hash(&[1u8; 32], &[2u8; 32])));
        println!("ANS   {}", hex(&answers_hash(&[0, 1, 2], &[10, 20, 30])));
        let session = Pubkey::new_from_array([3u8; 32]);
        let candidate = Pubkey::new_from_array([4u8; 32]);
        let leaf = ResultLeaf {
            test_session: session,
            candidate,
            roll_number: 21,
            name: "Alice",
            question_count: 3,
            score: 2,
            attempted: true,
            time_taken: 30,
            answers: &[0, 1, 2],
            timestamps: &[10, 20, 30],
        };
        println!("LEAF  {}", hex(&leaf.hash()));
        let mut frontier = [[0u8; 32]; TREE_DEPTH];
        for i in 0..5u32 {
            append(&mut frontier, i, hash(&i.to_le_bytes()).to_bytes()).unwrap();
        }
        println!("ROOT5 {}", hex(&root(&frontier, 5)));
        println!("PUB5  {}", hex(&published_root(&root(&frontier, 5), 5)));
    }

    /// Builds the root the slow, obvious way: pad to a full tree with
    /// empty subtrees and hash pairs upward. The incremental frontier has
    /// to agree with this at every count, or the proofs a client builds
    /// from the leaf list will not verify against what the chain stored.
    fn naive_root(leaves: &[[u8; 32]]) -> [u8; 32] {
        let zeros = zero_hashes();
        let mut level: Vec<[u8; 32]> = leaves.to_vec();
        for (h, zero) in zeros.iter().enumerate().take(TREE_DEPTH) {
            let _ = h;
            if level.len() % 2 == 1 {
                level.push(*zero);
            }
            if level.is_empty() {
                level.push(*zero);
                level.push(*zero);
            }
            level = level.chunks(2).map(|p| node_hash(&p[0], &p[1])).collect();
        }
        level[0]
    }

    fn leaf(i: u32) -> [u8; 32] {
        hash(&i.to_le_bytes()).to_bytes()
    }

    #[test]
    fn incremental_root_matches_a_naive_full_tree() {
        let mut frontier = [[0u8; 32]; TREE_DEPTH];
        let mut leaves: Vec<[u8; 32]> = Vec::new();
        for i in 0..300u32 {
            assert_eq!(root(&frontier, i), naive_root(&leaves), "count {i}");
            append(&mut frontier, i, leaf(i)).unwrap();
            leaves.push(leaf(i));
        }
        assert_eq!(root(&frontier, 300), naive_root(&leaves));
    }

    #[test]
    fn an_empty_tree_has_the_all_zero_subtree_root() {
        let frontier = [[0u8; 32]; TREE_DEPTH];
        let zeros = zero_hashes();
        let mut expected = [0u8; 32];
        for z in zeros.iter().take(TREE_DEPTH) {
            expected = node_hash(&expected, z);
        }
        assert_eq!(root(&frontier, 0), expected);
    }

    #[test]
    fn changing_any_leaf_changes_the_root() {
        let build = |swap: Option<(usize, [u8; 32])>| {
            let mut frontier = [[0u8; 32]; TREE_DEPTH];
            for i in 0..16u32 {
                let l = match swap {
                    Some((idx, replacement)) if idx == i as usize => replacement,
                    _ => leaf(i),
                };
                append(&mut frontier, i, l).unwrap();
            }
            root(&frontier, 16)
        };
        let base = build(None);
        for idx in 0..16 {
            assert_ne!(base, build(Some((idx, leaf(999)))), "leaf {idx} did not affect the root");
        }
    }

    /// The whole reason for the domain bytes: a 64-byte string that is
    /// really an internal node must not hash to a valid leaf.
    #[test]
    fn leaf_and_node_hashes_are_domain_separated() {
        let a = [1u8; 32];
        let b = [2u8; 32];
        let node = node_hash(&a, &b);

        let mut as_leaf = Vec::new();
        as_leaf.push(LEAF_TAG);
        as_leaf.extend_from_slice(&a);
        as_leaf.extend_from_slice(&b);
        assert_ne!(node, hash(&as_leaf).to_bytes());
    }

    #[test]
    fn the_published_root_depends_on_the_count() {
        let r = [9u8; 32];
        assert_ne!(published_root(&r, 1), published_root(&r, 2));
        assert_ne!(published_root(&r, 0), r);
    }

    #[test]
    fn a_leaf_is_bound_to_its_session_and_its_paper() {
        let session = Pubkey::new_unique();
        let other = Pubkey::new_unique();
        let candidate = Pubkey::new_unique();
        let base = ResultLeaf {
            test_session: session,
            candidate,
            roll_number: 1,
            name: "Alice",
            question_count: 3,
            score: 2,
            attempted: true,
            time_taken: 42,
            answers: &[0, 1, 2],
            timestamps: &[1, 2, 3],
        };
        let h = base.hash();

        // A proof must not carry across exams.
        let elsewhere = ResultLeaf { test_session: other, ..base };
        assert_ne!(h, elsewhere.hash());

        // Nor survive a changed paper, score or name.
        assert_ne!(h, ResultLeaf { answers: &[0, 1, 1], ..base }.hash());
        assert_ne!(h, ResultLeaf { score: 3, ..base }.hash());
        assert_ne!(h, ResultLeaf { name: "Bob", ..base }.hash());
        assert_ne!(h, ResultLeaf { timestamps: &[1, 2, 4], ..base }.hash());
    }

    /// The capacity is 2^DEPTH - 1 because the frontier has only DEPTH
    /// slots. Worth pinning: the natural guess is 2^DEPTH, and the
    /// append that proves otherwise is one no exam would ever reach.
    #[test]
    fn the_tree_refuses_to_overflow() {
        let mut frontier = [[0u8; 32]; TREE_DEPTH];
        assert_eq!(MAX_LEAVES, u16::MAX as u32);
        assert!(append(&mut frontier, MAX_LEAVES - 1, leaf(1)).is_ok());
        assert!(append(&mut frontier, MAX_LEAVES, leaf(1)).is_err());
    }
}
