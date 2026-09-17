/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/decexam.json`.
 */
export type Decexam = {
  "address": "HEWNPVrsErt39a1tumoF5uqC7NZ8qPiKWtnP2gkfT6q2",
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
        "One of the authorized multi-sig signers approves revealing the",
        "answer key, once the exam has ended. Independent from",
        "`approve_unlock`'s approvals -- this is the single most sensitive",
        "action in the program, so it gets its own threshold gate."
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
      "name": "fundVault",
      "docs": [
        "Authority tops up this session's shared vault, which",
        "`submit_answer`/`submit_test` draw on to reimburse candidates'",
        "submission-account rent -- see vault.rs."
      ],
      "discriminator": [
        26,
        33,
        207,
        242,
        119,
        108,
        134,
        73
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
          "name": "vault",
          "docs": [
            "No `init` -- a transfer to a not-yet-existing address is a normal,",
            "valid System Program operation and leaves it exactly like any",
            "other system-owned account holding a balance. Nothing here needs",
            "this account to already exist."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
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
      "args": [
        {
          "name": "amount",
          "type": "u64"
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
      "name": "markRevealMissed",
      "docs": [
        "Permissionless: records that the reveal window closed with the",
        "answer key still unrevealed. Takes no signer precisely so that the",
        "authority whose silence it documents cannot suppress it. Not",
        "terminal -- a late reveal is still accepted."
      ],
      "discriminator": [
        140,
        82,
        116,
        67,
        241,
        105,
        132,
        103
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
      "name": "registerStudent",
      "docs": [
        "Authority allots a unique roll number to a student ahead of the",
        "exam. The roll number's PDA seeding means a duplicate simply fails",
        "to register -- no separate uniqueness check needed. Same trick for",
        "`cnic_hash`: a sha256 of the student's government ID, hashed",
        "client-side so the raw ID never touches the chain."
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
          "name": "cnicMarker",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  110,
                  105,
                  99
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "arg",
                "path": "cnicHash"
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
            "trusted for `name`/`cnic_hash`."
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
          "name": "cnicHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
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
        "number and CNIC hash to register again."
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
        },
        {
          "name": "cnicMarker",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  110,
                  105,
                  99
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "account",
                "path": "registration.cnicHash",
                "account": "studentRegistration"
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
        "Authority reveals the accepted-answer table (one or more chunks);",
        "requires threshold `approve_reveal` approvals first, then is",
        "verified on-chain against the commitment made at test creation."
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
      "name": "selfRegisterStudent",
      "docs": [
        "Permissionless: a candidate registers themselves for an existing",
        "session, no wallet or authority approval needed -- signed by their",
        "own roll-number-derived keypair (see `studentIdentity.ts`). Same",
        "on-chain uniqueness guarantees as `register_student`."
      ],
      "discriminator": [
        238,
        145,
        183,
        151,
        138,
        171,
        180,
        204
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
          "name": "cnicMarker",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  110,
                  105,
                  99
                ]
              },
              {
                "kind": "account",
                "path": "testSession"
              },
              {
                "kind": "arg",
                "path": "cnicHash"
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
          "name": "rollNumber",
          "type": "u32"
        },
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "cnicHash",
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
      "name": "submitAnswer",
      "docs": [
        "Candidate submits (or changes) their answer for any question, in",
        "any order, until the exam window closes or their submission locks."
      ],
      "discriminator": [
        221,
        73,
        184,
        157,
        1,
        150,
        231,
        48
      ],
      "accounts": [
        {
          "name": "candidate",
          "writable": true,
          "signer": true,
          "relations": [
            "registration"
          ]
        },
        {
          "name": "testSession",
          "relations": [
            "registration"
          ]
        },
        {
          "name": "registration",
          "docs": [
            "Proves this signer is the candidate registered for this session.",
            "",
            "No `seeds` constraint and no `roll_number` argument on purpose:",
            "`Account<StudentRegistration>` already establishes that this",
            "account is owned by this program and carries the right",
            "discriminator, so it can only have been created by",
            "`register_student`/`self_register_student`. The two `has_one`s then",
            "pin it to exactly this (session, signer) pair. Re-deriving the PDA",
            "would prove nothing further and would force a roll number into",
            "every answer transaction."
          ]
        },
        {
          "name": "vault",
          "docs": [
            "This session's shared funding vault -- see vault.rs. Pays for",
            "`submission`'s rent via `load_or_init_submission`, not the",
            "candidate: a candidate's own wallet only ever needs enough for",
            "transaction fees, never the account rent, which is what actually",
            "made a no-show's stuck funding large enough to matter."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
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
          "name": "submission",
          "docs": [
            "CandidateSubmission>`: this account may not exist yet on a",
            "candidate's first answer, and Anchor would try to validate/",
            "deserialize a typed account before the handler ever runs. `seeds`",
            "+ `bump` here still verify the address and populate",
            "`ctx.bumps.submission`; `load_or_init_submission` does the actual",
            "existence check and, if needed, creation, checking the",
            "discriminator itself on the already-exists path via",
            "`CandidateSubmission::try_deserialize`."
          ],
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
          "name": "questionIndex",
          "type": "u8"
        },
        {
          "name": "answer",
          "type": "bytes"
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
          "signer": true,
          "relations": [
            "registration"
          ]
        },
        {
          "name": "testSession",
          "relations": [
            "registration"
          ]
        },
        {
          "name": "registration",
          "docs": [
            "Same registration binding as `SubmitAnswer` -- see the reasoning",
            "there for why this needs no `seeds` constraint. Required here too",
            "because `submit_test` can create the submission account on its own",
            "(an all-blank lock-in without ever calling `submit_answer`), so",
            "leaving it unbound would reopen the same hole."
          ]
        },
        {
          "name": "vault",
          "docs": [
            "See `SubmitAnswer`'s identical field."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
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
          "name": "submission",
          "docs": [
            "be the very first call for a candidate (an all-blank lock-in), so",
            "it needs the same possibly-not-yet-existing handling, and the same",
            "discriminator check on the already-exists path inside",
            "`load_or_init_submission`."
          ],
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
      "name": "withdrawVaultSurplus",
      "docs": [
        "Authority reclaims whatever is left in the vault -- surplus funding",
        "and every no-show's unclaimed share, in one call."
      ],
      "discriminator": [
        28,
        173,
        102,
        36,
        23,
        216,
        255,
        34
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
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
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
      "name": "cnicMarker",
      "discriminator": [
        14,
        131,
        99,
        232,
        38,
        172,
        2,
        20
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
      "name": "revealMissed",
      "discriminator": [
        68,
        34,
        124,
        1,
        108,
        189,
        243,
        133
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
    },
    {
      "name": "vaultFunded",
      "discriminator": [
        192,
        119,
        245,
        193,
        55,
        223,
        195,
        50
      ]
    },
    {
      "name": "vaultWithdrawn",
      "discriminator": [
        238,
        9,
        219,
        172,
        188,
        77,
        72,
        104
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
      "name": "revealDeadlineNotPassed",
      "msg": "The reveal deadline has not passed yet"
    },
    {
      "code": 6030,
      "name": "candidateNotRegistered",
      "msg": "This candidate is not registered for this test session"
    },
    {
      "code": 6031,
      "name": "registrationSessionMismatch",
      "msg": "That registration belongs to a different test session"
    },
    {
      "code": 6032,
      "name": "vaultUnderfunded",
      "msg": "The session vault does not hold enough to cover this submission's rent -- ask the creator to fund it"
    }
  ],
  "types": [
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
      "name": "cnicMarker",
      "docs": [
        "A marker account whose only purpose is to make \"this CNIC hash is",
        "already registered for this session\" a PDA-uniqueness violation, the",
        "same trick `StudentRegistration` itself uses for roll numbers. Seeded on",
        "`(test_session, cnic_hash)`, so `init` alone rejects a duplicate ID --",
        "no extra bookkeeping or lookup needed. The same ID *can* register again",
        "in a *different* session (a student sitting multiple exams), since the",
        "seed includes `test_session`."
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
            "docs": [
              "The roll number this ID was registered under, so the marker is",
              "independently useful as a hash -> roll-number lookup, not just an",
              "existence check."
            ],
            "type": "u32"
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
      "name": "revealMissed",
      "docs": [
        "The answer key was still unrevealed when the reveal window expired.",
        "This event, not `TestSession.status`, is the durable record: the status",
        "field is mutable and a later reveal moves it on to `Completed`, but the",
        "emitted log stays in the ledger permanently and is what `AuditLog`",
        "reconstructs from. Anyone can trigger it, so an authority cannot",
        "suppress evidence of their own silence."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "deadline",
            "type": "i64"
          },
          {
            "name": "markedAt",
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
        "the same number simply fails, no extra bookkeeping needed.",
        "",
        "This binds a roll number to a specific `candidate` pubkey, and",
        "`submit_answer`/`submit_test` will not accept a signature from anyone",
        "else. Earlier versions derived the candidate's keypair from",
        "`sha256(test_session || roll_number)` and stored no pubkey at all, which",
        "made the roll number itself the entire credential -- anyone who guessed",
        "a registered number could reconstruct that student's keypair and sit",
        "their exam. The roll number is now a lookup handle, not a secret."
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
            "docs": [
              "The one key permitted to answer as this student. Supplied at",
              "registration and never mutated afterwards: there is deliberately no",
              "instruction that rewrites it, because a setter on this field would",
              "hand whoever could call it the ability to take over a candidate --",
              "the precise attack the field exists to close. Rebinding means",
              "`remove_student` + register again, which is authority-gated and",
              "leaves an audit trail."
            ],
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
            "name": "cnicHash",
            "docs": [
              "sha256 of a normalized government ID (CNIC or equivalent), hashed",
              "client-side -- the raw ID never touches the chain, only this fixed-",
              "size commitment. Paired with `CnicMarker`'s `init` constraint below",
              "to reject a second registration under the same ID within this",
              "session, without exposing the ID itself on a public, permanent",
              "ledger. The plaintext is kept only in the registering browser's",
              "local storage, for the teacher's own physical ID check at exam time."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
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
              "`threshold` as unlock.",
              "",
              "Note what this does and does not buy: requiring approvals stops a",
              "lone authority from revealing unilaterally, but it cannot compel",
              "anyone to reveal at all -- withholding a secret is not something a",
              "chain can prevent. `REVEAL_WINDOW_SECONDS` and `mark_reveal_missed`",
              "cover that half, by making the silence permanent and public rather",
              "than preventing it. On a single-signer session (`threshold == 1`)",
              "this gate is consistency, not security."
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
          },
          {
            "name": "revealMissed"
          }
        ]
      }
    },
    {
      "name": "vaultFunded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "newBalance",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "vaultWithdrawn",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "testSession",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    }
  ]
};
