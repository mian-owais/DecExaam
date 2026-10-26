/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/decexam.json`.
 */
export type Decexam = {
  "address": "6AcZSp7eKWx7hB8QwTpM1MpzCutxq3qwFvkV8JKex6f8",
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
        "A listed signer approves revealing the answer key, once the exam",
        "has ended. Independent of `approve_unlock`: this is the most",
        "sensitive action in the program, so it has its own threshold and",
        "its own bitmap, and `reveal_answer_key` enforces it on every",
        "chunk."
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
        "A listed signer approves unlocking, recorded as a bit rather than",
        "a pubkey pushed onto a vector."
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
                  110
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
        "Discards an unused session, refunding `rent_payer`. Refused once",
        "the exam has begun -- the session is the permanent record."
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
        "Permissionless: closes the exam window once its time is up."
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
        "Creates a session: `payer` is separate from `authority` and is",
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
        "Registers a student and creates their submission up front, so the",
        "student's wallet never has to hold rent."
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
        "Removes a registration before the exam opens, refunding both",
        "accounts to `rent_payer`."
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
                  110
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
        "Authority reveals the flat answer key in chunks, verified against",
        "the commitment once complete.",
        "",
        "Requires `reveal_threshold` approvals via `approve_reveal`,",
        "re-checked on every chunk."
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
        "Authority publishes the question-paper decryption key, checked",
        "against the commitment made at creation."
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
        "Permissionless: scores one candidate once the key is revealed."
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
                "account": "candidateSubmission"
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
        "Candidate writes or clears answers. One byte per answer; 0xFF",
        "clears."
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
      "name": "submitTest",
      "docs": [
        "Candidate ends their own attempt early."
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
        }
      ],
      "args": []
    },
    {
      "name": "unlockSession",
      "docs": [
        "Permissionless: opens the exam window once the threshold is met",
        "and `start_time` has passed."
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
      "name": "submissionLocked",
      "msg": "This submission is already locked; no further answers can be submitted"
    },
    {
      "code": 6012,
      "name": "alreadyLocked",
      "msg": "This submission has already been locked"
    },
    {
      "code": 6013,
      "name": "testNotEnded",
      "msg": "The test has not ended yet"
    },
    {
      "code": 6014,
      "name": "answerKeyMismatch",
      "msg": "Provided answer key does not match the committed hash"
    },
    {
      "code": 6015,
      "name": "invalidChunk",
      "msg": "Answer key chunk starts at the wrong index"
    },
    {
      "code": 6016,
      "name": "tooManyAnswerKeyEntries",
      "msg": "Answer key chunk would exceed the question count"
    },
    {
      "code": 6017,
      "name": "keyNotRevealed",
      "msg": "The answer key has not been fully revealed yet"
    },
    {
      "code": 6018,
      "name": "alreadyScored",
      "msg": "This submission has already been scored"
    },
    {
      "code": 6019,
      "name": "registrationClosed",
      "msg": "Student registration is closed once the test has ended"
    },
    {
      "code": 6020,
      "name": "nameTooLong",
      "msg": "Student name exceeds the maximum allowed length"
    },
    {
      "code": 6021,
      "name": "sessionNameTooLong",
      "msg": "Session name exceeds the maximum allowed length"
    },
    {
      "code": 6022,
      "name": "contentKeyNotUnlocked",
      "msg": "Session must be unlocked before the content key can be revealed"
    },
    {
      "code": 6023,
      "name": "contentKeyAlreadyRevealed",
      "msg": "Content key has already been revealed"
    },
    {
      "code": 6024,
      "name": "contentKeyMismatch",
      "msg": "Provided content key does not match the committed hash"
    },
    {
      "code": 6025,
      "name": "revealApprovalsNotMet",
      "msg": "Not enough signer approvals yet to reveal the answer key"
    },
    {
      "code": 6026,
      "name": "invalidDuration",
      "msg": "Exam duration must be positive and fit a u16 of seconds"
    },
    {
      "code": 6027,
      "name": "invalidDisputeWindow",
      "msg": "Dispute window is outside the allowed range"
    },
    {
      "code": 6028,
      "name": "fundingTooLarge",
      "msg": "Student funding exceeds the per-student cap"
    },
    {
      "code": 6029,
      "name": "reservedAnswerByte",
      "msg": "0xFF is reserved to mean 'unanswered' and cannot be an answer key byte"
    },
    {
      "code": 6030,
      "name": "sessionHasCandidates",
      "msg": "Session still has registered candidates"
    },
    {
      "code": 6031,
      "name": "resultsAlreadyPublished",
      "msg": "Results have already been published for this session"
    },
    {
      "code": 6032,
      "name": "resultsNotPublished",
      "msg": "Results have not been published yet"
    },
    {
      "code": 6033,
      "name": "resultsIncomplete",
      "msg": "Not every registered candidate has been scored"
    },
    {
      "code": 6034,
      "name": "disputeWindowOpen",
      "msg": "The dispute window has not closed yet"
    },
    {
      "code": 6035,
      "name": "duplicateSigner",
      "msg": "The signer set contains a duplicate pubkey"
    }
  ],
  "types": [
    {
      "name": "answerEntry",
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
      "docs": [
        "One candidate's answers. Temporary: closed once results are published",
        "and the dispute window has passed, with the rent returning to whoever",
        "`rent_payer_kind` names.",
        "",
        "Created by `register_student` rather than on first answer, so the",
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
              "Covers the paired `StudentRegistration` too: `register_student`",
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
        "chain history. Emitted via CPI (see score_submission) because ten",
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
        "store the student's pubkey: that lives on the student's",
        "`CandidateSubmission`, which records both `candidate` and `roll_number`.",
        "The candidate's signing keypair is derived client-side from a secret",
        "per-student exam code, so the roll number alone is not a credential.",
        "This account is the authority-controlled allow-list (\"is this roll",
        "number registered for this test\") and holds the display name."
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
              "How many listed signers must `approve_reveal` before the answer",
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
              "fits the `u16` timestamps on `CandidateSubmission`."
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
              "This is also the commitment format: `reveal_answer_key` hashes",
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
