/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/decexam.json`.
 */
export type Decexam = {
  "address": "DExzNgkZctaxHEcCFL1haLD6QLR46pic38Uq3nwpcGJc",
  "metadata": {
    "name": "decexam",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Created with Anchor"
  },
  "instructions": [
    {
      "name": "approveReveal",
      "docs": [
        "Records a signer's approval to reveal the v1 answer key.",
        "",
        "**Historical, and it gates nothing.** This used to be documented",
        "here as \"its own threshold gate\", which was never true: nothing",
        "reads `reveal_approvals`, and `reveal_answer_key` below checks only",
        "`has_one = authority`. The claim mattered because these doc",
        "comments are compiled into the IDL the browser loads, so the one",
        "place an integrator would look asserted a control that did not",
        "exist. Kept callable rather than removed, since deleting it is a",
        "breaking IDL change for no behavioural gain, and v1 layouts cannot",
        "change while v1 sessions are live.",
        "",
        "v2 has the real gate: see `approve_reveal_v2`."
      ],
      "discriminator": [
        189,
        176,
        90,
        146,
        19,
        114,
        229,
        178
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "testSession",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "approveRevealV2",
      "docs": [
        "A listed signer approves revealing the answer key, once the exam",
        "has ended. Independent of `approve_unlock_v2`: this is the most",
        "sensitive action in the program, so it has its own threshold and",
        "its own bitmap, and `reveal_answer_key_v2` enforces it on every",
        "chunk."
      ],
      "discriminator": [
        174,
        126,
        158,
        175,
        59,
        89,
        30,
        119
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        },
        {
          "name": "signer",
          "signer": true
        }
      ],
      "args": []
    },
    {
      "name": "approveUnlock",
      "docs": [
        "One of the authorized multi-sig signers approves the unlock."
      ],
      "discriminator": [
        218,
        66,
        192,
        101,
        74,
        237,
        227,
        127
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "testSession",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "approveUnlockV2",
      "docs": [
        "A listed signer approves unlocking, recorded as a bit rather than",
        "a pubkey pushed onto a vector."
      ],
      "discriminator": [
        229,
        210,
        111,
        34,
        185,
        27,
        192,
        173
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        },
        {
          "name": "signer",
          "signer": true
        }
      ],
      "args": []
    },
    {
      "name": "closeCandidate",
      "docs": [
        "Permissionless: reclaims one candidate's registration and",
        "submission after the dispute window, refunding whoever paid."
      ],
      "discriminator": [
        241,
        131,
        80,
        29,
        254,
        200,
        56,
        131
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Whoever cranks this. Pays the fee, receives nothing."
          ],
          "signer": true
        },
        {
          "name": "rentPayer",
          "docs": [
            "The address the submission's `rent_payer_kind` names. Resolved in",
            "the constraint below rather than trusted, so a cranker cannot",
            "point the refund at themselves."
          ],
          "writable": true
        },
        {
          "name": "testSession",
          "relations": [
            "submission"
          ]
        },
        {
          "name": "registration",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  115,
                  116,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "arg",
                "path": "rollNumber"
              }
            ]
          }
        },
        {
          "name": "submission",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98,
                  109,
                  105,
                  115,
                  115,
                  105,
                  111,
                  110,
                  50
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "submission.candidate",
                "account": "candidateSubmissionV2"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "rollNumber",
          "type": "u32"
        }
      ]
    },
    {
      "name": "closeSession",
      "docs": [
        "Authority closes a TestSession it no longer wants (a mistaken or",
        "test creation, an abandoned draft), refunding its rent. Cleanup",
        "only -- doesn't cascade to any registrations/submissions/certificates",
        "that reference it."
      ],
      "discriminator": [
        68,
        114,
        178,
        140,
        222,
        38,
        248,
        211
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "testSession"
          ]
        },
        {
          "name": "testSession",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeSessionV2",
      "docs": [
        "Discards an unused session, refunding `rent_payer`. Refused once",
        "the exam has begun -- the session is the permanent record."
      ],
      "discriminator": [
        202,
        119,
        21,
        164,
        226,
        140,
        29,
        78
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "testSession"
          ]
        },
        {
          "name": "rentPayer",
          "writable": true
        },
        {
          "name": "testSession",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "endTest",
      "docs": [
        "Permissionless: flips the session to `Ended` once the shared exam",
        "window has closed. Every question has been available since unlock,",
        "so there is nothing left to release -- this is purely a time gate."
      ],
      "discriminator": [
        208,
        44,
        16,
        91,
        132,
        175,
        31,
        209
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "endTestV2",
      "docs": [
        "Permissionless: closes the exam window once its time is up."
      ],
      "discriminator": [
        246,
        177,
        227,
        138,
        191,
        206,
        24,
        166
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "extendDisputeWindow",
      "docs": [
        "Authority lengthens the dispute window. Increase only."
      ],
      "discriminator": [
        4,
        129,
        81,
        157,
        90,
        156,
        4,
        231
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "testSession"
          ]
        },
        {
          "name": "testSession",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "newWindowSeconds",
          "type": "u32"
        }
      ]
    },
    {
      "name": "initializeTestSession",
      "docs": [
        "Create a new TestSession. Commits the question-paper content hash",
        "and the answer-key commitment on-chain before any candidate can",
        "access anything, and configures the multi-sig signer set, approval",
        "threshold, scheduled start time, and the shared exam duration."
      ],
      "discriminator": [
        171,
        163,
        73,
        229,
        193,
        246,
        160,
        177
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true
        },
        {
          "name": "testSession",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  101,
                  115,
                  116,
                  95,
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              },
              {
                "kind": "arg",
                "path": "testId"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "testId",
          "type": "u64"
        },
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "signers",
          "type": {
            "vec": "pubkey"
          }
        },
        {
          "name": "threshold",
          "type": "u8"
        },
        {
          "name": "startTime",
          "type": "i64"
        },
        {
          "name": "questionCount",
          "type": "u8"
        },
        {
          "name": "durationSeconds",
          "type": "i64"
        },
        {
          "name": "questionsContentHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "questionsUri",
          "type": "string"
        },
        {
          "name": "contentKeyCommitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "answerKeyCommitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "answerByteCap",
          "type": "u8"
        }
      ]
    },
    {
      "name": "initializeTestSessionV2",
      "docs": [
        "Creates a v2 session: `payer` is separate from `authority` and is",
        "recorded, so every later close refunds whoever actually paid.",
        "",
        "Takes two independent thresholds. `threshold` gates the unlock;",
        "`reveal_threshold` gates publishing the answer key, which is the",
        "more sensitive of the two. Both are bounded to the signer count,",
        "and the signer set must contain no duplicates -- a repeated pubkey",
        "can only ever set one approval bit, which would make a threshold",
        "unreachable rather than merely weaker."
      ],
      "discriminator": [
        201,
        87,
        158,
        70,
        46,
        14,
        105,
        140
      ],
      "accounts": [
        {
          "name": "authority",
          "docs": [
            "Controls the test. Signs, but never pays."
          ],
          "signer": true
        },
        {
          "name": "payer",
          "docs": [
            "Pays for every account this session creates, and is refunded by",
            "every close. The same wallet as `authority` on an unsponsored",
            "test; DecExam's relayer on a sponsored one."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "testSession",
          "docs": [
            "Seeded on `authority`, not `payer`: the creator's address is what",
            "identifies their tests, and who paid must not change where a",
            "session lives."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110,
                  50
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              },
              {
                "kind": "arg",
                "path": "testId"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "testId",
          "type": "u64"
        },
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "signers",
          "type": {
            "vec": "pubkey"
          }
        },
        {
          "name": "threshold",
          "type": "u8"
        },
        {
          "name": "revealThreshold",
          "type": "u8"
        },
        {
          "name": "startTime",
          "type": "i64"
        },
        {
          "name": "questionCount",
          "type": "u8"
        },
        {
          "name": "durationSeconds",
          "type": "i64"
        },
        {
          "name": "disputeWindowSeconds",
          "type": "u32"
        },
        {
          "name": "questionsContentHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "questionsUri",
          "type": "string"
        },
        {
          "name": "contentKeyCommitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "answerKeyCommitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "issueCertificate",
      "docs": [
        "Authority issues a completion certificate for a scored candidate.",
        "A lightweight on-chain record (score, question count, timestamp) --",
        "not an SPL token/NFT -- seeded so double-issuance is impossible."
      ],
      "discriminator": [
        61,
        197,
        55,
        28,
        159,
        18,
        132,
        128
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "testSession"
          ]
        },
        {
          "name": "testSession",
          "relations": [
            "submission"
          ]
        },
        {
          "name": "submission"
        },
        {
          "name": "certificate",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  101,
                  114,
                  116,
                  105,
                  102,
                  105,
                  99,
                  97,
                  116,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "submission.candidate",
                "account": "candidateSubmission"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "openResults",
      "docs": [
        "Opens the results tree. Must land before any scoring."
      ],
      "discriminator": [
        130,
        14,
        1,
        61,
        7,
        184,
        78,
        42
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "testSession"
        },
        {
          "name": "accumulator",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  101,
                  115,
                  117,
                  108,
                  116,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "publishResults",
      "docs": [
        "Permissionless: writes the results root onto the session once",
        "every registered candidate has been scored, and closes the",
        "accumulator."
      ],
      "discriminator": [
        198,
        64,
        157,
        180,
        215,
        21,
        224,
        119
      ],
      "accounts": [
        {
          "name": "rentPayer",
          "docs": [
            "Gets the accumulator's rent back. Not a signer -- publication is",
            "permissionless, and the destination is fixed by the session, so",
            "whoever sends the transaction cannot redirect it."
          ],
          "writable": true
        },
        {
          "name": "testSession",
          "writable": true,
          "relations": [
            "accumulator"
          ]
        },
        {
          "name": "accumulator",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  101,
                  115,
                  117,
                  108,
                  116,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "registerStudent",
      "docs": [
        "Authority allots a unique roll number to a student ahead of the",
        "exam. The roll number's PDA seeding means a duplicate simply fails",
        "to register -- no separate uniqueness check needed. A student is",
        "identified by `(test_session, roll_number)` and nothing else."
      ],
      "discriminator": [
        108,
        126,
        219,
        150,
        153,
        225,
        102,
        92
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "testSession"
          ]
        },
        {
          "name": "testSession"
        },
        {
          "name": "registration",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  115,
                  116,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "arg",
                "path": "rollNumber"
              }
            ]
          }
        },
        {
          "name": "candidate",
          "docs": [
            "The student's derived exam keypair (rollNumber.ts's",
            "deriveStudentKeypair) -- no on-chain state of its own, just a",
            "System-owned address that receives `fund_lamports`. Not a PDA of",
            "this program, so it can't be constrained by seeds here; the client",
            "is trusted to pass the right address the same way it's already",
            "trusted for `name`."
          ],
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "rollNumber",
          "type": "u32"
        },
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "fundLamports",
          "type": "u64"
        }
      ]
    },
    {
      "name": "registerStudentV2",
      "docs": [
        "Registers a student and creates their submission up front, so the",
        "student's wallet never has to hold rent."
      ],
      "discriminator": [
        44,
        85,
        61,
        44,
        145,
        175,
        86,
        175
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "testSession"
          ]
        },
        {
          "name": "payer",
          "docs": [
            "Must be the address the session recorded at creation, so the rent",
            "these two accounts hold is refundable to exactly one known party."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "testSession",
          "writable": true
        },
        {
          "name": "registration",
          "docs": [
            "Shares v1's `roster` seeds and layout -- the registration account",
            "did not need to change, and reusing it keeps roll-number lookups",
            "identical across both versions."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  115,
                  116,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "arg",
                "path": "rollNumber"
              }
            ]
          }
        },
        {
          "name": "submission",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98,
                  109,
                  105,
                  115,
                  115,
                  105,
                  111,
                  110,
                  50
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "candidate"
              }
            ]
          }
        },
        {
          "name": "candidate",
          "docs": [
            "The student's derived exam keypair (rollNumber.ts's",
            "`deriveStudentKeypair`). Not a PDA of this program, so it cannot be",
            "constrained by seeds; the client is trusted to pass the right",
            "address, exactly as v1 already trusts it for `name`."
          ],
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "rollNumber",
          "type": "u32"
        },
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "fundLamports",
          "type": "u64"
        }
      ]
    },
    {
      "name": "removeStudent",
      "docs": [
        "Authority removes a student's registration, freeing their roll",
        "number to register again."
      ],
      "discriminator": [
        211,
        213,
        6,
        187,
        74,
        206,
        19,
        4
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "testSession"
          ]
        },
        {
          "name": "testSession"
        },
        {
          "name": "registration",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  115,
                  116,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "arg",
                "path": "rollNumber"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "rollNumber",
          "type": "u32"
        }
      ]
    },
    {
      "name": "removeStudentV2",
      "docs": [
        "Removes a registration before the exam opens, refunding both",
        "accounts to `rent_payer`."
      ],
      "discriminator": [
        154,
        163,
        48,
        19,
        64,
        226,
        151,
        64
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "testSession"
          ]
        },
        {
          "name": "rentPayer",
          "docs": [
            "Receives the rent from both closed accounts. Constrained to the",
            "address the session recorded, so removal cannot be used to route a",
            "sponsor's deposit to whoever signs."
          ],
          "writable": true
        },
        {
          "name": "testSession",
          "writable": true,
          "relations": [
            "submission"
          ]
        },
        {
          "name": "registration",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  115,
                  116,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "arg",
                "path": "rollNumber"
              }
            ]
          }
        },
        {
          "name": "submission",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98,
                  109,
                  105,
                  115,
                  115,
                  105,
                  111,
                  110,
                  50
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "submission.candidate",
                "account": "candidateSubmissionV2"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "rollNumber",
          "type": "u32"
        }
      ]
    },
    {
      "name": "revealAnswerKey",
      "docs": [
        "Authority reveals the accepted-answer table (one or more chunks),",
        "verified on-chain against the commitment made at test creation.",
        "",
        "Single-authority: multi-sig gates only `unlock_session` in v1. The",
        "commitment check proves the key was fixed before the exam opened",
        "and not altered afterwards, but says nothing about *when* it was",
        "published or by how many parties. `reveal_answer_key_v2` is the",
        "version with a threshold."
      ],
      "discriminator": [
        77,
        161,
        135,
        150,
        111,
        20,
        104,
        241
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        },
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "testSession"
          ]
        }
      ],
      "args": [
        {
          "name": "startIndex",
          "type": "u8"
        },
        {
          "name": "chunk",
          "type": {
            "vec": {
              "defined": {
                "name": "questionAnswerKey"
              }
            }
          }
        },
        {
          "name": "salt",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "revealAnswerKeyV2",
      "docs": [
        "Authority reveals the flat answer key in chunks, verified against",
        "the commitment once complete.",
        "",
        "Requires `reveal_threshold` approvals via `approve_reveal_v2`,",
        "re-checked on every chunk. Unlike v1's docstring, this one is",
        "enforced."
      ],
      "discriminator": [
        35,
        225,
        32,
        2,
        234,
        237,
        130,
        40
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        },
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "testSession"
          ]
        }
      ],
      "args": [
        {
          "name": "startIndex",
          "type": "u8"
        },
        {
          "name": "chunk",
          "type": "bytes"
        },
        {
          "name": "salt",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "revealContentKey",
      "docs": [
        "Authority reveals the AES-256-GCM key needed to decrypt the question",
        "paper, once the session is unlocked; verified on-chain against the",
        "commitment made at test creation."
      ],
      "discriminator": [
        52,
        90,
        152,
        229,
        189,
        49,
        87,
        84
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        },
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "testSession"
          ]
        }
      ],
      "args": [
        {
          "name": "contentKey",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "revealContentKeyV2",
      "docs": [
        "Authority publishes the question-paper decryption key, checked",
        "against the commitment made at creation."
      ],
      "discriminator": [
        91,
        59,
        251,
        209,
        61,
        112,
        238,
        74
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        },
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "testSession"
          ]
        }
      ],
      "args": [
        {
          "name": "contentKey",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "scoreSubmission",
      "docs": [
        "Permissionless: scores a candidate's submission once the answer",
        "key has been fully revealed."
      ],
      "discriminator": [
        133,
        77,
        147,
        204,
        107,
        246,
        14,
        194
      ],
      "accounts": [
        {
          "name": "testSession",
          "relations": [
            "submission"
          ]
        },
        {
          "name": "submission",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "scoreSubmissionV2",
      "docs": [
        "Permissionless: scores one candidate once the key is revealed."
      ],
      "discriminator": [
        126,
        161,
        107,
        247,
        235,
        251,
        13,
        243
      ],
      "accounts": [
        {
          "name": "testSession",
          "relations": [
            "submission",
            "accumulator"
          ]
        },
        {
          "name": "submission",
          "writable": true
        },
        {
          "name": "registration",
          "docs": [
            "Supplies the student's name for the leaf. Seeded on the roll",
            "number the submission itself carries, so a cranker cannot pair a",
            "submission with somebody else's registration."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  115,
                  116,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "submission.rollNumber",
                "account": "candidateSubmissionV2"
              }
            ]
          }
        },
        {
          "name": "accumulator",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  101,
                  115,
                  117,
                  108,
                  116,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              }
            ]
          }
        },
        {
          "name": "eventAuthority"
        },
        {
          "name": "program"
        }
      ],
      "args": []
    },
    {
      "name": "submitAnswers",
      "docs": [
        "Candidate submits (or changes) answers for any questions, in any",
        "order, until the exam window closes or their submission locks.",
        "Batched: a whole paper is one call at the answer-byte-cap this app",
        "produces, rather than one call per question."
      ],
      "discriminator": [
        142,
        178,
        58,
        248,
        113,
        129,
        119,
        142
      ],
      "accounts": [
        {
          "name": "candidate",
          "writable": true,
          "signer": true
        },
        {
          "name": "testSession"
        },
        {
          "name": "submission",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98,
                  109,
                  105,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "candidate"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "entries",
          "type": {
            "vec": {
              "defined": {
                "name": "answerEntry"
              }
            }
          }
        }
      ]
    },
    {
      "name": "submitAnswersV2",
      "docs": [
        "Candidate writes or clears answers. One byte per answer; 0xFF",
        "clears."
      ],
      "discriminator": [
        84,
        130,
        128,
        63,
        209,
        8,
        226,
        138
      ],
      "accounts": [
        {
          "name": "candidate",
          "signer": true,
          "relations": [
            "submission"
          ]
        },
        {
          "name": "testSession",
          "relations": [
            "submission"
          ]
        },
        {
          "name": "submission",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98,
                  109,
                  105,
                  115,
                  115,
                  105,
                  111,
                  110,
                  50
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "candidate"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "entries",
          "type": {
            "vec": {
              "defined": {
                "name": "answerEntryV2"
              }
            }
          }
        }
      ]
    },
    {
      "name": "submitTest",
      "docs": [
        "Candidate explicitly finalizes their submission early. Immediate",
        "and irreversible."
      ],
      "discriminator": [
        79,
        241,
        205,
        116,
        240,
        19,
        37,
        105
      ],
      "accounts": [
        {
          "name": "candidate",
          "writable": true,
          "signer": true
        },
        {
          "name": "testSession"
        },
        {
          "name": "submission",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98,
                  109,
                  105,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "candidate"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "submitTestV2",
      "docs": [
        "Candidate ends their own attempt early."
      ],
      "discriminator": [
        181,
        46,
        114,
        226,
        88,
        160,
        98,
        164
      ],
      "accounts": [
        {
          "name": "candidate",
          "signer": true,
          "relations": [
            "submission"
          ]
        },
        {
          "name": "testSession",
          "relations": [
            "submission"
          ]
        },
        {
          "name": "submission",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98,
                  109,
                  105,
                  115,
                  115,
                  105,
                  111,
                  110,
                  50
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "candidate"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "unlockSession",
      "docs": [
        "Permissionless: flips the session open once threshold approvals",
        "AND the scheduled start time are both satisfied. Opens the shared",
        "exam window (`start_time..start_time+duration_seconds`)."
      ],
      "discriminator": [
        163,
        14,
        96,
        37,
        209,
        225,
        119,
        63
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "unlockSessionV2",
      "docs": [
        "Permissionless: opens the exam window once the threshold is met",
        "and `start_time` has passed."
      ],
      "discriminator": [
        226,
        65,
        182,
        24,
        255,
        53,
        57,
        217
      ],
      "accounts": [
        {
          "name": "testSession",
          "writable": true
        }
      ],
      "args": []
    }
  ],
  "accounts": [
    {
      "name": "candidateSubmission",
      "discriminator": [
        197,
        92,
        10,
        232,
        255,
        78,
        47,
        235
      ]
    },
    {
      "name": "candidateSubmissionV2",
      "discriminator": [
        77,
        170,
        161,
        190,
        99,
        120,
        174,
        85
      ]
    },
    {
      "name": "certificate",
      "discriminator": [
        202,
        229,
        222,
        220,
        116,
        20,
        74,
        67
      ]
    },
    {
      "name": "resultsAccumulator",
      "discriminator": [
        48,
        198,
        83,
        247,
        213,
        41,
        70,
        94
      ]
    },
    {
      "name": "studentRegistration",
      "discriminator": [
        56,
        74,
        49,
        213,
        138,
        191,
        52,
        53
      ]
    },
    {
      "name": "testSession",
      "discriminator": [
        251,
        67,
        1,
        159,
        43,
        144,
        159,
        219
      ]
    },
    {
      "name": "testSessionV2",
      "discriminator": [
        42,
        63,
        249,
        36,
        223,
        6,
        117,
        149
      ]
    }
  ],
  "events": [
    {
      "name": "answerKeyRevealed",
      "discriminator": [
        231,
        173,
        7,
        223,
        167,
        225,
        10,
        30
      ]
    },
    {
      "name": "candidateClosed",
      "discriminator": [
        13,
        75,
        66,
        20,
        62,
        49,
        106,
        86
      ]
    },
    {
      "name": "certificateIssued",
      "discriminator": [
        62,
        59,
        26,
        207,
        181,
        234,
        201,
        52
      ]
    },
    {
      "name": "contentKeyRevealed",
      "discriminator": [
        50,
        167,
        60,
        16,
        159,
        222,
        41,
        157
      ]
    },
    {
      "name": "resultLeafAppended",
      "discriminator": [
        203,
        229,
        179,
        41,
        136,
        32,
        241,
        208
      ]
    },
    {
      "name": "resultsPublished",
      "discriminator": [
        33,
        196,
        78,
        202,
        48,
        234,
        70,
        236
      ]
    },
    {
      "name": "sessionClosed",
      "discriminator": [
        57,
        237,
        11,
        243,
        194,
        34,
        120,
        27
      ]
    },
    {
      "name": "sessionInitialized",
      "discriminator": [
        22,
        195,
        156,
        137,
        167,
        239,
        207,
        87
      ]
    },
    {
      "name": "sessionUnlocked",
      "discriminator": [
        100,
        81,
        187,
        104,
        65,
        202,
        50,
        58
      ]
    },
    {
      "name": "studentRegistered",
      "discriminator": [
        158,
        56,
        218,
        59,
        137,
        24,
        20,
        185
      ]
    },
    {
      "name": "studentRemoved",
      "discriminator": [
        70,
        127,
        13,
        190,
        220,
        1,
        78,
        242
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "invalidQuestionCount",
      "msg": "Question count must be greater than zero"
    },
    {
      "code": 6001,
      "name": "tooManyItems",
      "msg": "Too many signers or questions provided (exceeds program maximum)"
    },
    {
      "code": 6002,
      "name": "invalidThreshold",
      "msg": "Threshold must be between 1 and the number of signers"
    },
    {
      "code": 6003,
      "name": "unauthorizedSigner",
      "msg": "Signer is not authorized for this test session"
    },
    {
      "code": 6004,
      "name": "alreadyApproved",
      "msg": "Signer has already approved this unlock"
    },
    {
      "code": 6005,
      "name": "alreadyUnlocked",
      "msg": "Session is already unlocked"
    },
    {
      "code": 6006,
      "name": "unlockConditionsNotMet",
      "msg": "Unlock conditions not yet met: need both signer threshold and start time"
    },
    {
      "code": 6007,
      "name": "sessionNotUnlocked",
      "msg": "Session must be unlocked before answers can be submitted"
    },
    {
      "code": 6008,
      "name": "examWindowClosed",
      "msg": "The exam window has closed"
    },
    {
      "code": 6009,
      "name": "examWindowStillOpen",
      "msg": "The exam window has not closed yet"
    },
    {
      "code": 6010,
      "name": "wrongQuestionIndex",
      "msg": "Submitted question index is out of range for this test"
    },
    {
      "code": 6011,
      "name": "answerTooLong",
      "msg": "Answer exceeds the maximum allowed length"
    },
    {
      "code": 6012,
      "name": "submissionLocked",
      "msg": "This submission is already locked; no further answers can be submitted"
    },
    {
      "code": 6013,
      "name": "alreadyLocked",
      "msg": "This submission has already been locked"
    },
    {
      "code": 6014,
      "name": "testNotEnded",
      "msg": "The test has not ended yet"
    },
    {
      "code": 6015,
      "name": "answerKeyMismatch",
      "msg": "Provided answer key does not match the committed hash"
    },
    {
      "code": 6016,
      "name": "invalidChunk",
      "msg": "Answer key chunk starts at the wrong index"
    },
    {
      "code": 6017,
      "name": "tooManyAnswerKeyEntries",
      "msg": "Answer key chunk would exceed the question count"
    },
    {
      "code": 6018,
      "name": "keyNotRevealed",
      "msg": "The answer key has not been fully revealed yet"
    },
    {
      "code": 6019,
      "name": "alreadyScored",
      "msg": "This submission has already been scored"
    },
    {
      "code": 6020,
      "name": "registrationClosed",
      "msg": "Student registration is closed once the test has ended"
    },
    {
      "code": 6021,
      "name": "nameTooLong",
      "msg": "Student name exceeds the maximum allowed length"
    },
    {
      "code": 6022,
      "name": "sessionNameTooLong",
      "msg": "Session name exceeds the maximum allowed length"
    },
    {
      "code": 6023,
      "name": "notScored",
      "msg": "Submission must be scored before a certificate can be issued"
    },
    {
      "code": 6024,
      "name": "contentKeyNotUnlocked",
      "msg": "Session must be unlocked before the content key can be revealed"
    },
    {
      "code": 6025,
      "name": "contentKeyAlreadyRevealed",
      "msg": "Content key has already been revealed"
    },
    {
      "code": 6026,
      "name": "contentKeyMismatch",
      "msg": "Provided content key does not match the committed hash"
    },
    {
      "code": 6027,
      "name": "revealApprovalsNotMet",
      "msg": "Not enough signer approvals yet to reveal the answer key"
    },
    {
      "code": 6028,
      "name": "invalidAnswerByteCap",
      "msg": "Answer byte cap must be between 1 and the program maximum"
    },
    {
      "code": 6029,
      "name": "invalidDuration",
      "msg": "Exam duration must be positive and fit a u16 of seconds"
    },
    {
      "code": 6030,
      "name": "invalidDisputeWindow",
      "msg": "Dispute window is outside the allowed range"
    },
    {
      "code": 6031,
      "name": "fundingTooLarge",
      "msg": "Student funding exceeds the per-student cap"
    },
    {
      "code": 6032,
      "name": "reservedAnswerByte",
      "msg": "0xFF is reserved to mean 'unanswered' and cannot be an answer key byte"
    },
    {
      "code": 6033,
      "name": "sessionHasCandidates",
      "msg": "Session still has registered candidates"
    },
    {
      "code": 6034,
      "name": "resultsAlreadyPublished",
      "msg": "Results have already been published for this session"
    },
    {
      "code": 6035,
      "name": "resultsNotPublished",
      "msg": "Results have not been published yet"
    },
    {
      "code": 6036,
      "name": "resultsIncomplete",
      "msg": "Not every registered candidate has been scored"
    },
    {
      "code": 6037,
      "name": "disputeWindowOpen",
      "msg": "The dispute window has not closed yet"
    },
    {
      "code": 6038,
      "name": "duplicateSigner",
      "msg": "The signer set contains a duplicate pubkey"
    }
  ],
  "types": [
    {
      "name": "answerEntry",
      "docs": [
        "One answer in a batch: which question, and the canonical answer bytes."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "questionIndex",
            "type": "u8"
          },
          {
            "name": "answer",
            "type": "bytes"
          }
        ]
      }
    },
    {
      "name": "answerEntryV2",
      "docs": [
        "One answer in a batch. Two bytes, against v1's six: the answer is a",
        "single byte rather than a length-prefixed `Vec<u8>`, because mcq and",
        "trueFalse are the only question types and both encode to exactly one."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "questionIndex",
            "type": "u8"
          },
          {
            "name": "answer",
            "docs": [
              "`UNANSWERED` (0xFF) clears a previously given answer. Every other",
              "value is stored as-is."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "answerKeyRevealed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "questionCount",
            "type": "u8"
          },
          {
            "name": "revealedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "candidateClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "rollNumber",
            "type": "u32"
          },
          {
            "name": "closedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "candidateSubmission",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "candidate",
            "docs": [
              "The candidate who owns this submission."
            ],
            "type": "pubkey"
          },
          {
            "name": "testSession",
            "docs": [
              "The TestSession this submission belongs to."
            ],
            "type": "pubkey"
          },
          {
            "name": "answers",
            "docs": [
              "One entry per question, holding the candidate's normalized answer",
              "for that question (empty = unanswered). Upserted by question index,",
              "so a candidate may revisit and change an answer freely until locked."
            ],
            "type": {
              "vec": "bytes"
            }
          },
          {
            "name": "timestamps",
            "docs": [
              "Seconds since `TestSession.start_time` of the most recent submission",
              "for each question, used to cross-reference against camera/",
              "invigilation footage if a timing anomaly is flagged. Relative to",
              "`start_time` (not a raw unix timestamp) so it fits in `u32` instead",
              "of `i64` -- an exam window measured in years, not seconds, would be",
              "needed to overflow this, comfortably beyond any real exam duration."
            ],
            "type": {
              "vec": "u32"
            }
          },
          {
            "name": "locked",
            "docs": [
              "True once the candidate has clicked \"submit test\" or the exam",
              "window has closed -- either way, no further answer changes are",
              "accepted for this submission."
            ],
            "type": "bool"
          },
          {
            "name": "score",
            "docs": [
              "Number of correct answers, populated by `score_submission`."
            ],
            "type": "u16"
          },
          {
            "name": "scored",
            "docs": [
              "Whether this submission has already been scored."
            ],
            "type": "bool"
          },
          {
            "name": "bump",
            "docs": [
              "PDA bump."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "candidateSubmissionV2",
      "docs": [
        "One candidate's answers. Temporary: closed once results are published",
        "and the dispute window has passed, with the rent returning to whoever",
        "`rent_payer_kind` names.",
        "",
        "Created by `register_student_v2` rather than on first answer, so the",
        "student's wallet never pays rent and can be funded for fees alone --",
        "which is what removes the silent-drop failure mode, since an",
        "underfunded payer's transaction is accepted and then never processed."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "layoutVersion",
            "type": "u8"
          },
          {
            "name": "candidate",
            "type": "pubkey"
          },
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "rollNumber",
            "docs": [
              "Needed to build this candidate's results leaf and to find their",
              "registration without a second lookup."
            ],
            "type": "u32"
          },
          {
            "name": "rentPayerKind",
            "docs": [
              "Covers the paired `StudentRegistration` too: `register_student_v2`",
              "creates both with the same payer and `close_candidate` closes both."
            ],
            "type": {
              "defined": {
                "name": "rentPayerKind"
              }
            }
          },
          {
            "name": "answers",
            "docs": [
              "One byte per question. `UNANSWERED` (0xFF) means no answer -- free,",
              "because mcq and trueFalse answers are an option index or a 0/1 flag",
              "and can never reach 255. The answer key rejects 0xFF so the",
              "sentinel can never be scored as correct."
            ],
            "type": "bytes"
          },
          {
            "name": "timestamps",
            "docs": [
              "Seconds since `start_time`, per question. Nothing on-chain reads",
              "these; the client does (time taken, and the newer-wins merge",
              "against its offline cache), which is why they shrank to `u16`",
              "rather than going away."
            ],
            "type": {
              "vec": "u16"
            }
          },
          {
            "name": "locked",
            "type": "bool"
          },
          {
            "name": "score",
            "docs": [
              "Correct answers. `u8` because `question_count` is a `u8`."
            ],
            "type": "u8"
          },
          {
            "name": "scored",
            "type": "bool"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "certificate",
      "docs": [
        "A lightweight, non-transferable on-chain completion record -- not an SPL",
        "token/NFT, just a PDA an authority issues once a candidate's submission",
        "is scored. One per (test_session, candidate); the PDA's `init` makes",
        "double-issuance for the same candidate impossible by construction.",
        "Deliberately doesn't duplicate the candidate's name/roll number (already",
        "on `StudentRegistration`, keyed by roll number) or the answer key -- it",
        "only records the fact and result of completion."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "candidate",
            "type": "pubkey"
          },
          {
            "name": "score",
            "docs": [
              "Copied from `CandidateSubmission.score` at issuance time."
            ],
            "type": "u16"
          },
          {
            "name": "questionCount",
            "docs": [
              "Copied from `TestSession.question_count` at issuance time, so the",
              "certificate is self-contained (doesn't require re-fetching the",
              "session to know the denominator, e.g. after the session is pruned",
              "or in an offline verification context)."
            ],
            "type": "u8"
          },
          {
            "name": "issuedAt",
            "docs": [
              "On-chain timestamp when the certificate was issued."
            ],
            "type": "i64"
          },
          {
            "name": "bump",
            "docs": [
              "PDA bump."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "certificateIssued",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "candidate",
            "type": "pubkey"
          },
          {
            "name": "score",
            "type": "u16"
          },
          {
            "name": "questionCount",
            "type": "u8"
          },
          {
            "name": "issuedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "contentKeyRevealed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "revealedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "questionAnswerKey",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "accepted",
            "type": {
              "vec": "bytes"
            }
          }
        ]
      }
    },
    {
      "name": "rentPayerKind",
      "docs": [
        "Who paid the rent on an account, so a close can give it back to them.",
        "",
        "Refund routing is the one place a bug moves real money without anyone",
        "noticing. Pay rent from a DecExam relayer and refund the creator, and",
        "every test quietly drains the treasury into customer wallets; pay from",
        "the creator and refund the relayer, and DecExam pockets its customers'",
        "deposits. v1 already has the smaller version of this bug, which is why",
        "`self_register_student` is gone.",
        "",
        "This is one byte rather than a stored `Pubkey` because a close already",
        "has every candidate address in scope: `close_candidate` must load the",
        "session (for the dispute window) and the submission, so",
        "`session.authority`, `session.rent_payer` and `submission.candidate`",
        "are all on hand and the discriminant just picks between them. A",
        "`Pubkey` field would re-record 32 bytes per student of information the",
        "instruction already holds.",
        "",
        "It cannot name an arbitrary fourth payer. Add a variant if one appears",
        "-- do not reach for a raw pubkey and lose the invariant that every",
        "refund target is one the program can independently verify."
      ],
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "authority"
          },
          {
            "name": "sponsor"
          },
          {
            "name": "candidate"
          }
        ]
      }
    },
    {
      "name": "resultLeafAppended",
      "docs": [
        "One candidate's result, as it went into the tree.",
        "",
        "Carries the whole leaf preimage, not a summary: these events are the",
        "fallback for rebuilding a proof once `close_candidate` has removed",
        "the submissions, so anything missing here is unrecoverable from",
        "chain history. Emitted via CPI (see score_submission_v2) because ten",
        "of them in one transaction would crowd the 10 KB program-log limit."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "leafIndex",
            "type": "u16"
          },
          {
            "name": "rollNumber",
            "type": "u32"
          },
          {
            "name": "candidate",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "score",
            "type": "u8"
          },
          {
            "name": "questionCount",
            "type": "u8"
          },
          {
            "name": "attempted",
            "type": "bool"
          },
          {
            "name": "timeTaken",
            "type": "u16"
          },
          {
            "name": "answers",
            "type": "bytes"
          },
          {
            "name": "timestamps",
            "type": {
              "vec": "u16"
            }
          }
        ]
      }
    },
    {
      "name": "resultsAccumulator",
      "docs": [
        "Holds the growing Merkle frontier while results are being scored, and",
        "is closed when they are published.",
        "",
        "A separate account rather than fields on the session because the",
        "frontier is 512 bytes of scaffolding: useful for the minutes between",
        "the first score and `publish_results`, worthless afterwards. Keeping",
        "it off the one account that is never closable means those bytes are",
        "refunded instead of paid for forever."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "layoutVersion",
            "type": "u8"
          },
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "count",
            "docs": [
              "Leaves appended so far. `publish_results` requires this to equal",
              "the session's `submissions_count`."
            ],
            "type": "u16"
          },
          {
            "name": "frontier",
            "docs": [
              "One node per level; see `merkle::append`."
            ],
            "type": {
              "array": [
                {
                  "array": [
                    "u8",
                    32
                  ]
                },
                16
              ]
            }
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "resultsPublished",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "resultsRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "resultsCount",
            "type": "u16"
          },
          {
            "name": "publishedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "sessionClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "closedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "sessionInitialized",
      "docs": [
        "One event per meaningful TestSession state transition, so an off-chain",
        "listener (or the audit-log UI, see AuditLog.tsx) can reconstruct a",
        "session's full history from transaction logs alone, instead of only",
        "ever seeing its current on-chain snapshot. Every event carries",
        "`test_session` and a `Clock`-sourced timestamp so it's self-contained --",
        "no need to cross-reference the transaction's own blockTime."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "questionCount",
            "type": "u8"
          },
          {
            "name": "startTime",
            "type": "i64"
          },
          {
            "name": "durationSeconds",
            "type": "i64"
          },
          {
            "name": "questionsContentHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "createdAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "sessionUnlocked",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "approvalsCount",
            "type": "u8"
          },
          {
            "name": "threshold",
            "type": "u8"
          },
          {
            "name": "unlockedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "studentRegistered",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "rollNumber",
            "type": "u32"
          },
          {
            "name": "selfRegistered",
            "docs": [
              "Always `false` since `self_register_student` was removed (it",
              "refunded the creator for rent the student had paid). Kept rather",
              "than dropped: removing a field changes this event's serialized",
              "layout, and every `StudentRegistered` already written to chain",
              "history would then decode wrong. v2's self-service path sets a",
              "payer on the account itself instead of flagging it here."
            ],
            "type": "bool"
          },
          {
            "name": "registeredAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "studentRegistration",
      "docs": [
        "One per (test_session, roll_number), PDA-seeded on the roll number so",
        "`init` itself enforces \"unique roll number\" -- a second registration at",
        "the same number simply fails, no extra bookkeeping needed. Does *not*",
        "store the student's pubkey: the candidate's actual signing keypair is",
        "derived client-side, deterministically, from",
        "`sha256(test_session || roll_number)`, so the same roll number always",
        "reconstructs the same identity on any device with nothing to look up.",
        "This account exists purely as an authority-controlled allow-list --",
        "\"is this roll number registered for this test\" -- and for the display",
        "name. Note the resulting identity's only credential is the roll number",
        "itself; anyone who knows or guesses a registered roll number can act as",
        "that student. Fine for a classroom testing tool, not a substitute for",
        "real per-student authentication in a higher-stakes deployment."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "rollNumber",
            "type": "u32"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "bump",
            "docs": [
              "PDA bump."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "studentRemoved",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "rollNumber",
            "type": "u32"
          },
          {
            "name": "removedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "testSession",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "docs": [
              "The institution / teacher / test authority that created this session."
            ],
            "type": "pubkey"
          },
          {
            "name": "name",
            "docs": [
              "Human-readable name the authority gives this session at creation",
              "(e.g. \"Grade 10 Midterm -- Physics\"), so students picking a session",
              "to join see something meaningful instead of a raw pubkey. Purely",
              "cosmetic -- nothing on-chain keys off it."
            ],
            "type": "string"
          },
          {
            "name": "signers",
            "docs": [
              "The set of pubkeys authorized to approve the multi-sig unlock",
              "(e.g. subject teacher, exam coordinator, district education office)."
            ],
            "type": {
              "vec": "pubkey"
            }
          },
          {
            "name": "threshold",
            "docs": [
              "Number of approvals required before the session can unlock (e.g. 2-of-3)."
            ],
            "type": "u8"
          },
          {
            "name": "approvals",
            "docs": [
              "Signers who have already approved the unlock."
            ],
            "type": {
              "vec": "pubkey"
            }
          },
          {
            "name": "startTime",
            "docs": [
              "Unix timestamp before which the session cannot unlock, even if the",
              "approval threshold has already been met. Also the start of the",
              "shared exam window once unlocked."
            ],
            "type": "i64"
          },
          {
            "name": "isUnlocked",
            "docs": [
              "Flipped to true once threshold + start_time conditions are both met."
            ],
            "type": "bool"
          },
          {
            "name": "questionCount",
            "docs": [
              "Total number of questions in this test."
            ],
            "type": "u8"
          },
          {
            "name": "durationSeconds",
            "docs": [
              "Length (in seconds) of the exam window, starting at `start_time`.",
              "Every candidate shares the same `start_time..start_time+duration_seconds`",
              "window -- there is no per-question pacing; once unlocked, every",
              "question is available to answer (in any order) until the window",
              "closes or a candidate submits early."
            ],
            "type": "i64"
          },
          {
            "name": "questionsContentHash",
            "docs": [
              "sha256 of the off-chain *plaintext* question paper -- prompts,",
              "options/blanks/pairs, no correct answers -- computed before",
              "encryption. Checked client-side against the decrypted paper once",
              "`content_key_revealed`, proving it wasn't swapped after creation."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "questionsUri",
            "docs": [
              "Off-chain pointer (IPFS/Arweave/...) to the *encrypted* question",
              "paper. Confidentiality comes from `questions_decryption_key` being",
              "withheld until `reveal_content_key`, not from access control on the",
              "storage layer itself -- ciphertext at this URI is safe to serve to",
              "anyone at any time."
            ],
            "type": "string"
          },
          {
            "name": "contentKeyCommitment",
            "docs": [
              "sha256(content_key), committed at creation time. `content_key` is an",
              "AES-256-GCM key generated client-side and known only to the creator's",
              "browser (see paperKeyStore.ts) until `reveal_content_key`, which",
              "verifies the revealed key against this commitment before publishing",
              "it on-chain. Same commit-reveal shape as `answer_key_commitment`,",
              "gating access to the question paper the same way that field gates",
              "access to the answer key."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "questionsDecryptionKey",
            "docs": [
              "The AES-256-GCM key needed to decrypt the question paper at",
              "`questions_uri`. Zeroed/meaningless until `content_key_revealed`."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "contentKeyRevealed",
            "docs": [
              "Whether `questions_decryption_key` has been revealed and verified",
              "against `content_key_commitment`. Gates client access to the",
              "question paper the same way `key_revealed` gates access to the",
              "answer key."
            ],
            "type": "bool"
          },
          {
            "name": "answerKeyCommitment",
            "docs": [
              "sha256(borsh(answer_key_table) || salt), committed at creation time,",
              "long before any candidate can see the questions. Proves the key was",
              "fixed in advance once it is later revealed and checked."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "revealedAnswerKey",
            "docs": [
              "Populated incrementally by `reveal_answer_key` once the exam has",
              "ended; one entry per question, each holding the accepted normalized",
              "answer(s) for that question. Empty until reveal begins."
            ],
            "type": {
              "vec": {
                "defined": {
                  "name": "questionAnswerKey"
                }
              }
            }
          },
          {
            "name": "keyRevealed",
            "docs": [
              "Whether the answer key has been fully revealed and verified against",
              "`answer_key_commitment`."
            ],
            "type": "bool"
          },
          {
            "name": "revealApprovals",
            "docs": [
              "Signers (from `signers`) who have approved revealing the answer key.",
              "Independent from `approvals` (which is permanently consumed by the",
              "unlock decision and can't be reused here) -- `reveal_answer_key` is",
              "the single most sensitive action in the program, so it gets its own",
              "threshold-gated approval, checked against the same `signers`/",
              "`threshold` as unlock."
            ],
            "type": {
              "vec": "pubkey"
            }
          },
          {
            "name": "salt",
            "docs": [
              "The salt used in `answer_key_commitment = sha256(borsh(revealed_answer_key)",
              "|| salt)`, persisted once reveal completes and the hash check passes.",
              "Zeroed/meaningless before `key_revealed`. Stored so anyone can",
              "independently recompute and verify the commitment afterward without",
              "digging through transaction history for the `reveal_answer_key` call",
              "that originally carried it."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "status",
            "docs": [
              "Current lifecycle stage of the exam."
            ],
            "type": {
              "defined": {
                "name": "testStatus"
              }
            }
          },
          {
            "name": "answerByteCap",
            "docs": [
              "Max bytes any single answer in this session's key/submissions may",
              "use, computed client-side at creation as the true longest accepted",
              "answer across the whole key (mcq/trueFalse are always exactly 1 byte",
              "-- see `canonicalizeAnswer` in answerKey.ts -- so an all-mcq/",
              "trueFalse exam gets `answer_byte_cap = 1`), capped at",
              "`MAX_ANSWER_BYTES`. Replaces the flat `MAX_ANSWER_BYTES` ceiling",
              "every question previously paid for regardless of its actual type --",
              "this is by far the largest lever on `CandidateSubmission`'s",
              "(student-paid) rent, and a secondary one on this account's own",
              "`revealed_answer_key` term below."
            ],
            "type": "u8"
          },
          {
            "name": "bump",
            "docs": [
              "PDA bump."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "testSessionV2",
      "docs": [
        "The exam's permanent record.",
        "",
        "Unlike v1 this is never closable once unlocked: it carries the results",
        "root every certificate verifies against, and at ~0.004 SOL it is the",
        "cheapest thing in the design to keep forever. Everything else a test",
        "creates is temporary and refundable.",
        "",
        "Separate type, not a new field on `TestSession`. Anchor derives an",
        "account's 8-byte discriminator from its struct *name*, so adding a",
        "field to `TestSession` would leave old and new accounts sharing one",
        "discriminator: `Account<TestSession>` would accept a v1 account and",
        "then fail inside Borsh, or -- worse -- decode it into garbage if the",
        "length prefixes happened to line up. There is no realloc and no",
        "migration path in this program, so those accounts could never be",
        "repaired."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "layoutVersion",
            "docs": [
              "Always 2. Sits at a fixed offset before any variable-length field,",
              "so a future v3 can branch on it without decoding the whole account.",
              "The discriminator is the real version switch; this is cheap",
              "insurance on top of it."
            ],
            "type": "u8"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "rentPayer",
            "docs": [
              "Who paid for this account, and the `Sponsor` target for every",
              "account created under this session. The session is the one account",
              "with no parent to read this from, so it stores the address itself."
            ],
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "signers",
            "type": {
              "vec": "pubkey"
            }
          },
          {
            "name": "threshold",
            "type": "u8"
          },
          {
            "name": "approvalBitmap",
            "docs": [
              "One bit per entry in `signers`. v1 spent `4 + 32 * MAX_SIGNERS`",
              "bytes on a `Vec<Pubkey>` to record at most five booleans."
            ],
            "type": "u8"
          },
          {
            "name": "revealThreshold",
            "docs": [
              "How many listed signers must `approve_reveal_v2` before the answer",
              "key can be revealed. Independent of `threshold`, which gates only",
              "the unlock.",
              "",
              "Revealing the key is the most sensitive action in the program --",
              "after it lands, every answer is public and scoring is mechanical --",
              "so it gets its own gate rather than riding on the unlock's. v1",
              "documented such a gate but never enforced one (`approve_reveal`",
              "recorded approvals that nothing ever read), and the first cut of v2",
              "dropped the instruction entirely. Set it to 1 for a solo teacher",
              "and nothing changes for them; an institution can require several."
            ],
            "type": "u8"
          },
          {
            "name": "revealApprovalBitmap",
            "docs": [
              "One bit per entry in `signers`, as `approval_bitmap` is for the",
              "unlock. Separate so approving an unlock is never mistaken for",
              "consenting to a reveal."
            ],
            "type": "u8"
          },
          {
            "name": "startTime",
            "type": "i64"
          },
          {
            "name": "isUnlocked",
            "type": "bool"
          },
          {
            "name": "questionCount",
            "type": "u8"
          },
          {
            "name": "durationSeconds",
            "docs": [
              "Bounded to `MAX_DURATION_SECONDS` at init so elapsed time always",
              "fits the `u16` timestamps on `CandidateSubmissionV2`."
            ],
            "type": "i64"
          },
          {
            "name": "questionsContentHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "questionsUri",
            "type": "string"
          },
          {
            "name": "contentKeyCommitment",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "questionsDecryptionKey",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "contentKeyRevealed",
            "type": "bool"
          },
          {
            "name": "answerKeyCommitment",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "revealedAnswerKey",
            "docs": [
              "Flat, one byte per question -- v1 stored a `Vec<QuestionAnswerKey>`",
              "that reserved two variant slots and three length prefixes per",
              "question to hold a single byte. Only mcq and trueFalse exist, and",
              "both are exactly one byte.",
              "",
              "This is also the commitment format: `reveal_answer_key_v2` hashes",
              "these bytes with the salt and checks the result against",
              "`answer_key_commitment`, so the client's commitment builder has to",
              "change in lockstep or a session becomes permanently unscorable."
            ],
            "type": "bytes"
          },
          {
            "name": "keyRevealed",
            "type": "bool"
          },
          {
            "name": "salt",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "testStatus"
              }
            }
          },
          {
            "name": "disputeWindowSeconds",
            "docs": [
              "How long after `results_published_at` the per-candidate accounts",
              "stay readable before anyone may close them."
            ],
            "type": "u32"
          },
          {
            "name": "submissionsCount",
            "docs": [
              "Registered candidates with a submission account. `publish_results`",
              "refuses unless the accumulator has scored exactly this many, so an",
              "authority cannot publish a root that leaves a student out."
            ],
            "type": "u16"
          },
          {
            "name": "resultsCount",
            "type": "u16"
          },
          {
            "name": "resultsRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "resultsPublishedAt",
            "docs": [
              "Zero until `publish_results`. Also the clock the dispute window",
              "counts from."
            ],
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "testStatus",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "created"
          },
          {
            "name": "unlocked"
          },
          {
            "name": "ended"
          },
          {
            "name": "completed"
          }
        ]
      }
    }
  ]
};
