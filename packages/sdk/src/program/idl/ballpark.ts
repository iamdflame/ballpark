/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/ballpark.json`.
 */
export type Ballpark = {
  "address": "6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3",
  "metadata": {
    "name": "ballpark",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Ballpark: buy any range of a numeric question from one pool; settles from Jupiter Prediction's on-chain results"
  },
  "instructions": [
    {
      "name": "addBuckets",
      "discriminator": [
        207,
        70,
        14,
        179,
        203,
        86,
        203,
        158
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "start",
          "type": "u8"
        },
        {
          "name": "lower",
          "type": {
            "vec": "i64"
          }
        },
        {
          "name": "resultAccounts",
          "type": {
            "vec": "pubkey"
          }
        }
      ]
    },
    {
      "name": "buy",
      "discriminator": [
        102,
        6,
        61,
        18,
        1,
        218,
        235,
        234
      ],
      "accounts": [
        {
          "name": "trader",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "traderUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "instructions",
          "address": "Sysvar1nstructions1111111111111111111111111"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "priceSigner",
          "docs": [
            "Co-signs the transaction (read-only, never the fee payer). Must be config.price_signer:",
            "checked in the handler after the quote and price checks, with QuoteWrongSigner."
          ],
          "signer": true
        }
      ],
      "args": [
        {
          "name": "lo",
          "type": "u8"
        },
        {
          "name": "hi",
          "type": "u8"
        },
        {
          "name": "shares",
          "type": "u64"
        },
        {
          "name": "maxCost",
          "type": "u64"
        },
        {
          "name": "quoteIxIndex",
          "type": "u8"
        }
      ]
    },
    {
      "name": "closeMarket",
      "discriminator": [
        88,
        154,
        248,
        186,
        48,
        14,
        123,
        244
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "createMarket",
      "discriminator": [
        103,
        226,
        97,
        235,
        200,
        188,
        251,
        254
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "config.marketCount",
                "account": "config"
              }
            ]
          }
        },
        {
          "name": "vault",
          "relations": [
            "config"
          ]
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "createMarketParams"
            }
          }
        }
      ]
    },
    {
      "name": "deposit",
      "discriminator": [
        242,
        35,
        198,
        137,
        82,
        225,
        242,
        182
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "adminUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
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
      "name": "initConfig",
      "discriminator": [
        23,
        235,
        115,
        232,
        168,
        96,
        1,
        231
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint"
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
              }
            ]
          }
        },
        {
          "name": "program",
          "address": "6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3"
        },
        {
          "name": "programData"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "priceSigner",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "redeem",
      "discriminator": [
        184,
        12,
        86,
        149,
        70,
        196,
        97,
        225
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "position"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          },
          "relations": [
            "position"
          ]
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "ownerUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "sell",
      "discriminator": [
        51,
        230,
        133,
        164,
        1,
        127,
        131,
        173
      ],
      "accounts": [
        {
          "name": "trader",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "traderUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "instructions",
          "address": "Sysvar1nstructions1111111111111111111111111"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "priceSigner",
          "docs": [
            "Co-signs the transaction (read-only, never the fee payer). Must be config.price_signer:",
            "checked in the handler after the quote and price checks, with QuoteWrongSigner."
          ],
          "signer": true
        }
      ],
      "args": [
        {
          "name": "lo",
          "type": "u8"
        },
        {
          "name": "hi",
          "type": "u8"
        },
        {
          "name": "shares",
          "type": "u64"
        },
        {
          "name": "minProceeds",
          "type": "u64"
        },
        {
          "name": "quoteIxIndex",
          "type": "u8"
        }
      ]
    },
    {
      "name": "setAdmin",
      "discriminator": [
        251,
        163,
        0,
        52,
        91,
        194,
        187,
        92
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "newAdmin",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "setMarketFees",
      "discriminator": [
        196,
        84,
        69,
        197,
        217,
        141,
        37,
        236
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "fees",
          "type": {
            "defined": {
              "name": "feeParams"
            }
          }
        }
      ]
    },
    {
      "name": "setMarketPaused",
      "discriminator": [
        233,
        31,
        161,
        248,
        178,
        111,
        102,
        65
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "paused",
          "type": "bool"
        }
      ]
    },
    {
      "name": "setPaused",
      "discriminator": [
        91,
        60,
        125,
        192,
        176,
        225,
        166,
        218
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "paused",
          "type": "bool"
        }
      ]
    },
    {
      "name": "setPriceSigner",
      "discriminator": [
        95,
        60,
        180,
        216,
        70,
        79,
        14,
        153
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "priceSigner",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "settle",
      "discriminator": [
        175,
        42,
        185,
        87,
        144,
        131,
        102,
        212
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        },
        {
          "name": "result",
          "docs": [
            "for `bucket` at creation, data is a final MarketResult at its own PDA."
          ]
        }
      ],
      "args": [
        {
          "name": "bucket",
          "type": "u8"
        }
      ]
    },
    {
      "name": "topUpMarket",
      "discriminator": [
        33,
        52,
        136,
        80,
        65,
        27,
        97,
        144
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        },
        {
          "name": "vault",
          "relations": [
            "config"
          ]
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
      "name": "voidExpired",
      "discriminator": [
        179,
        175,
        239,
        30,
        9,
        24,
        238,
        223
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "withdraw",
      "discriminator": [
        183,
        18,
        70,
        156,
        148,
        109,
        161,
        34
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "destination",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "market",
      "discriminator": [
        219,
        190,
        213,
        55,
        0,
        227,
        198,
        154
      ]
    },
    {
      "name": "position",
      "discriminator": [
        170,
        188,
        143,
        228,
        122,
        64,
        247,
        208
      ]
    }
  ],
  "events": [
    {
      "name": "bought",
      "discriminator": [
        193,
        56,
        215,
        24,
        156,
        76,
        42,
        104
      ]
    },
    {
      "name": "bucketsAdded",
      "discriminator": [
        204,
        9,
        30,
        20,
        103,
        41,
        24,
        145
      ]
    },
    {
      "name": "marketClosed",
      "discriminator": [
        86,
        91,
        119,
        43,
        94,
        0,
        217,
        113
      ]
    },
    {
      "name": "marketCreated",
      "discriminator": [
        88,
        184,
        130,
        231,
        226,
        84,
        6,
        58
      ]
    },
    {
      "name": "marketToppedUp",
      "discriminator": [
        69,
        38,
        5,
        240,
        132,
        122,
        255,
        203
      ]
    },
    {
      "name": "poolDeposit",
      "discriminator": [
        58,
        186,
        106,
        66,
        167,
        37,
        218,
        6
      ]
    },
    {
      "name": "poolWithdraw",
      "discriminator": [
        223,
        193,
        161,
        9,
        198,
        172,
        89,
        137
      ]
    },
    {
      "name": "redeemed",
      "discriminator": [
        14,
        29,
        183,
        71,
        31,
        165,
        107,
        38
      ]
    },
    {
      "name": "settled",
      "discriminator": [
        232,
        210,
        40,
        17,
        142,
        124,
        145,
        238
      ]
    },
    {
      "name": "sold",
      "discriminator": [
        205,
        203,
        210,
        202,
        96,
        11,
        192,
        10
      ]
    },
    {
      "name": "voided",
      "discriminator": [
        32,
        48,
        163,
        95,
        71,
        91,
        86,
        179
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "quoteMissing",
      "msg": "No Ed25519 quote instruction at quote_ix_index before this instruction"
    },
    {
      "code": 6001,
      "name": "quoteBadProgram",
      "msg": "The quote instruction is not the native Ed25519 program"
    },
    {
      "code": 6002,
      "name": "quoteBadLayout",
      "msg": "The Ed25519 instruction or the quote message does not have the required layout"
    },
    {
      "code": 6003,
      "name": "quoteWrongSigner",
      "msg": "The quote was not signed by the configured price signer"
    },
    {
      "code": 6004,
      "name": "quoteWrongMarket",
      "msg": "The quote is for a different market"
    },
    {
      "code": 6005,
      "name": "quoteStale",
      "msg": "The quote is older than this market's maximum quote age"
    },
    {
      "code": 6006,
      "name": "quoteFromFuture",
      "msg": "The quote is timestamped in the future"
    },
    {
      "code": 6007,
      "name": "quoteOutOfOrder",
      "msg": "The quote is older than one this market already used"
    },
    {
      "code": 6008,
      "name": "quoteBadSum",
      "msg": "The quote's probabilities do not sum to 1,000,000 ppm within tolerance"
    },
    {
      "code": 6009,
      "name": "quoteBucketCount",
      "msg": "The quote's bucket count does not match the market"
    },
    {
      "code": 6010,
      "name": "rangeInvalid",
      "msg": "The range or bucket is outside the market"
    },
    {
      "code": 6011,
      "name": "costAboveMax",
      "msg": "The cost is above the trader's maximum"
    },
    {
      "code": 6012,
      "name": "proceedsBelowMin",
      "msg": "The proceeds are below the trader's minimum"
    },
    {
      "code": 6013,
      "name": "marketClosed",
      "msg": "The market has closed for trading"
    },
    {
      "code": 6014,
      "name": "marketNotOpen",
      "msg": "The market is not open (settled, voided, or its buckets are not all set)"
    },
    {
      "code": 6015,
      "name": "paused",
      "msg": "Trading is paused"
    },
    {
      "code": 6016,
      "name": "capExceeded",
      "msg": "The trade would let the market's worst case exceed its cap (a buy must also leave the sell reserve)"
    },
    {
      "code": 6017,
      "name": "tradeTooSmall",
      "msg": "The trade is below the minimum size"
    },
    {
      "code": 6018,
      "name": "tradeTooLarge",
      "msg": "The trade is above the maximum size"
    },
    {
      "code": 6019,
      "name": "resultWrongOwner",
      "msg": "The result account is not owned by Jupiter Prediction"
    },
    {
      "code": 6020,
      "name": "resultWrongAccount",
      "msg": "The result account is not the one recorded for this bucket"
    },
    {
      "code": 6021,
      "name": "resultBadData",
      "msg": "The result account does not hold a valid Jupiter MarketResult at its address"
    },
    {
      "code": 6022,
      "name": "resultIsNo",
      "msg": "The result for this bucket is NO"
    },
    {
      "code": 6023,
      "name": "resultNotFinal",
      "msg": "The result is not final (claims disabled or before its settlement time)"
    },
    {
      "code": 6024,
      "name": "notClosedYet",
      "msg": "The market has not closed yet"
    },
    {
      "code": 6025,
      "name": "deadlineNotReached",
      "msg": "The market's settlement deadline has not passed"
    },
    {
      "code": 6026,
      "name": "unauthorized",
      "msg": "The signer is not authorized"
    },
    {
      "code": 6027,
      "name": "insufficientFreeFunds",
      "msg": "Not enough free funds in the vault"
    },
    {
      "code": 6028,
      "name": "mathOverflow",
      "msg": "Math overflow"
    },
    {
      "code": 6029,
      "name": "invalidParams",
      "msg": "Invalid market or fee parameters"
    },
    {
      "code": 6030,
      "name": "priceTooHigh",
      "msg": "This range would price above $0.99 per share; the pool does not sell it"
    },
    {
      "code": 6031,
      "name": "notSettled",
      "msg": "The market is not settled or voided yet"
    },
    {
      "code": 6032,
      "name": "insufficientShares",
      "msg": "The position holds fewer shares than requested"
    },
    {
      "code": 6033,
      "name": "wrongMint",
      "msg": "Token account has the wrong mint"
    },
    {
      "code": 6034,
      "name": "quoteNotUnique",
      "msg": "The transaction carries more than one Ed25519 instruction; a trade takes exactly one quote"
    },
    {
      "code": 6035,
      "name": "resultPredatesMarket",
      "msg": "The result account was created before this market"
    },
    {
      "code": 6036,
      "name": "owedOutstanding",
      "msg": "The market still owes positions money; it can close once every payout is redeemed"
    }
  ],
  "types": [
    {
      "name": "bought",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "lo",
            "type": "u8"
          },
          {
            "name": "hi",
            "type": "u8"
          },
          {
            "name": "shares",
            "type": "u64"
          },
          {
            "name": "amount",
            "docs": [
              "USDC base units paid."
            ],
            "type": "u64"
          },
          {
            "name": "pricePpm",
            "type": "u64"
          },
          {
            "name": "quoteTs",
            "type": "i64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "bucketsAdded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "start",
            "type": "u8"
          },
          {
            "name": "count",
            "type": "u8"
          },
          {
            "name": "complete",
            "type": "bool"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "config",
      "docs": [
        "PDA [\"config\"]. One per program."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "docs": [
              "Signs every admin instruction."
            ],
            "type": "pubkey"
          },
          {
            "name": "priceSigner",
            "docs": [
              "The only key whose Ed25519-signed quotes buys and sells accept."
            ],
            "type": "pubkey"
          },
          {
            "name": "usdcMint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "docs": [
              "Token account PDA [\"vault\"], authority = this config PDA."
            ],
            "type": "pubkey"
          },
          {
            "name": "paused",
            "docs": [
              "Stops buys on every market. Sells, settlement, voids and redeems stay open."
            ],
            "type": "bool"
          },
          {
            "name": "locked",
            "docs": [
              "What the vault must keep for all markets: cap + net_premium per open market,",
              "owed per settled or voided market."
            ],
            "type": "u64"
          },
          {
            "name": "marketCount",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "vaultBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "createMarketParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "title",
            "type": "string"
          },
          {
            "name": "unit",
            "type": "string"
          },
          {
            "name": "sourceEvent",
            "docs": [
              "e.g. \"POLY-1471365\""
            ],
            "type": "string"
          },
          {
            "name": "decimals",
            "docs": [
              "Scale of `lower` (a lower edge of 125 with decimals 1 reads 12.5)."
            ],
            "type": "u8"
          },
          {
            "name": "numBuckets",
            "type": "u8"
          },
          {
            "name": "lower",
            "docs": [
              "The first buckets (possibly all of them). The rest are appended with `add_buckets`,",
              "because 26+ buckets do not fit one 1,232-byte transaction. Trading opens only when",
              "all `num_buckets` are set."
            ],
            "type": {
              "vec": "i64"
            }
          },
          {
            "name": "resultAccounts",
            "docs": [
              "Expected Jupiter `MarketResult` address of each bucket, same length as `lower`."
            ],
            "type": {
              "vec": "pubkey"
            }
          },
          {
            "name": "cap",
            "docs": [
              "Pool money reserved for this market: its worst case can never exceed cap + net premium."
            ],
            "type": "u64"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "settleDeadline",
            "docs": [
              "0 = close_ts + 14 days."
            ],
            "type": "i64"
          },
          {
            "name": "fees",
            "type": {
              "defined": {
                "name": "feeParams"
              }
            }
          }
        ]
      }
    },
    {
      "name": "feeParams",
      "docs": [
        "Per-market trading parameters (admin-set; `set_market_fees` affects future trades only)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "baseFeeBps",
            "type": "u16"
          },
          {
            "name": "narrowFeeBps",
            "type": "u16"
          },
          {
            "name": "impactBpsPerK",
            "type": "u16"
          },
          {
            "name": "minPricePpm",
            "type": "u32"
          },
          {
            "name": "minTradeShares",
            "type": "u64"
          },
          {
            "name": "maxTradeShares",
            "type": "u64"
          },
          {
            "name": "quoteMaxAgeSecs",
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "market",
      "docs": [
        "PDA [\"market\", id u64 LE]. Fixed-size fields first so their offsets are stable for filters."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "numBuckets",
            "type": "u8"
          },
          {
            "name": "decimals",
            "type": "u8"
          },
          {
            "name": "status",
            "docs": [
              "0 open, 1 settled, 2 voided."
            ],
            "type": "u8"
          },
          {
            "name": "winner",
            "docs": [
              "Winning bucket once settled; 255 otherwise."
            ],
            "type": "u8"
          },
          {
            "name": "paused",
            "type": "bool"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "settleDeadline",
            "type": "i64"
          },
          {
            "name": "createdTs",
            "type": "i64"
          },
          {
            "name": "lastQuoteTs",
            "docs": [
              "Newest quote timestamp any trade on this market used."
            ],
            "type": "i64"
          },
          {
            "name": "cap",
            "type": "u64"
          },
          {
            "name": "netPremium",
            "docs": [
              "Buy costs minus sell proceeds (USDC base units)."
            ],
            "type": "i64"
          },
          {
            "name": "costBasisOpen",
            "docs": [
              "Sum of the cost basis of all open positions: what a void refunds."
            ],
            "type": "u64"
          },
          {
            "name": "owed",
            "docs": [
              "After settle/void: what the vault still owes this market's positions."
            ],
            "type": "u64"
          },
          {
            "name": "volume",
            "docs": [
              "Buy costs plus sell proceeds (USDC base units)."
            ],
            "type": "u64"
          },
          {
            "name": "trades",
            "type": "u64"
          },
          {
            "name": "fees",
            "type": {
              "defined": {
                "name": "feeParams"
              }
            }
          },
          {
            "name": "title",
            "type": "string"
          },
          {
            "name": "unit",
            "type": "string"
          },
          {
            "name": "sourceEvent",
            "type": "string"
          },
          {
            "name": "lower",
            "docs": [
              "Bucket i covers [lower[i], lower[i+1]); the first may read \"below lower[1]\",",
              "the last is open-ended."
            ],
            "type": {
              "vec": "i64"
            }
          },
          {
            "name": "resultAccounts",
            "type": {
              "vec": "pubkey"
            }
          },
          {
            "name": "liab",
            "docs": [
              "Shares that pay if bucket i wins (length num_buckets from creation)."
            ],
            "type": {
              "vec": "u64"
            }
          }
        ]
      }
    },
    {
      "name": "marketClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "rent",
            "docs": [
              "Lamports of rent returned to the admin."
            ],
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "marketCreated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "numBuckets",
            "type": "u8"
          },
          {
            "name": "bucketsSet",
            "type": "u8"
          },
          {
            "name": "cap",
            "type": "u64"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "settleDeadline",
            "type": "i64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "marketToppedUp",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "docs": [
              "USDC base units moved from free vault funds into the market's cap."
            ],
            "type": "u64"
          },
          {
            "name": "cap",
            "docs": [
              "The market's cap after the top-up."
            ],
            "type": "u64"
          },
          {
            "name": "locked",
            "docs": [
              "config.locked after the top-up."
            ],
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "poolDeposit",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "vaultBalance",
            "type": "u64"
          },
          {
            "name": "locked",
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "poolWithdraw",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "vaultBalance",
            "type": "u64"
          },
          {
            "name": "locked",
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "position",
      "docs": [
        "PDA [\"position\", market, owner, [lo], [hi]]. Buying the same range again adds to it."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "lo",
            "type": "u8"
          },
          {
            "name": "hi",
            "type": "u8"
          },
          {
            "name": "shares",
            "docs": [
              "Shares in USDC base units of payout: 1_000_000 shares pay $1 if the range wins."
            ],
            "type": "u64"
          },
          {
            "name": "costBasis",
            "docs": [
              "USDC base units paid for the shares still held (pro-rata reduced on sells)."
            ],
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "redeemed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "lo",
            "type": "u8"
          },
          {
            "name": "hi",
            "type": "u8"
          },
          {
            "name": "shares",
            "type": "u64"
          },
          {
            "name": "amount",
            "docs": [
              "USDC base units paid out (0 for a losing range)."
            ],
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "settled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "winner",
            "type": "u8"
          },
          {
            "name": "result",
            "type": "pubkey"
          },
          {
            "name": "owed",
            "docs": [
              "What the vault now owes the winning positions in total."
            ],
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "sold",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "lo",
            "type": "u8"
          },
          {
            "name": "hi",
            "type": "u8"
          },
          {
            "name": "shares",
            "type": "u64"
          },
          {
            "name": "amount",
            "docs": [
              "USDC base units received."
            ],
            "type": "u64"
          },
          {
            "name": "pricePpm",
            "type": "u64"
          },
          {
            "name": "quoteTs",
            "type": "i64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "voided",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "reason",
            "docs": [
              "Jupiter's outcome code (2 split, 3 refund), or 255 when voided after the deadline."
            ],
            "type": "u8"
          },
          {
            "name": "owed",
            "docs": [
              "What the vault now owes, in total, as cost-basis refunds."
            ],
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    }
  ]
};
