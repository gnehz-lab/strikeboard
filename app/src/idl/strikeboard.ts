/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/strikeboard.json`.
 */
export type Strikeboard = {
  "address": "CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf",
  "metadata": {
    "name": "strikeboard",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "StrikeBoard: short-duration parimutuel YES/NO crypto price markets settled by Pyth (devnet demo)"
  },
  "instructions": [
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
          "name": "config"
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "user",
          "writable": true,
          "signer": true
        },
        {
          "name": "systemProgram"
        }
      ],
      "args": [
        {
          "name": "side",
          "type": {
            "defined": {
              "name": "side"
            }
          }
        },
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "claim",
      "discriminator": [
        62,
        198,
        214,
        193,
        213,
        159,
        108,
        210
      ],
      "accounts": [
        {
          "name": "market"
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "user",
          "writable": true,
          "signer": true
        },
        {
          "name": "systemProgram"
        }
      ],
      "args": []
    },
    {
      "name": "closePosition",
      "docs": [
        "Close a claimed (or zero) position to reclaim its rent. Losing positions in a resolved market",
        "may also be closed since they can never claim."
      ],
      "discriminator": [
        123,
        134,
        81,
        0,
        49,
        68,
        98,
        98
      ],
      "accounts": [
        {
          "name": "market"
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "user",
          "writable": true,
          "signer": true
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
          "name": "config",
          "writable": true
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "creatorPosition",
          "writable": true
        },
        {
          "name": "creator",
          "writable": true,
          "signer": true
        },
        {
          "name": "systemProgram"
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
      "name": "initializeConfig",
      "discriminator": [
        208,
        127,
        21,
        1,
        194,
        190,
        196,
        70
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true
        },
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "systemProgram"
        }
      ],
      "args": []
    },
    {
      "name": "resolve",
      "docs": [
        "Permissionless settlement from a Pyth `PriceUpdateV2` account owned by one of the official",
        "receivers in `ALLOWED_PYTH_RECEIVERS` (a free sponsored push-feed account, or an update posted",
        "from Hermes). Freshness is validated against the market's settlement window — NOT against the",
        "current clock — so resolve can happen any time after expiry with an update whose",
        "publish_time lies in [expiry_ts, expiry_ts + settle_window_secs]."
      ],
      "discriminator": [
        246,
        150,
        236,
        206,
        108,
        63,
        58,
        10
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "priceUpdate",
          "docs": [
            "`ALLOWED_PYTH_RECEIVERS`, then `PriceUpdateV2::try_deserialize` (discriminator + layout),",
            "Full verification, feed id and publish_time window."
          ]
        },
        {
          "name": "resolver",
          "signer": true
        }
      ],
      "args": []
    },
    {
      "name": "setPaused",
      "docs": [
        "Admin-only kill switch for *new* markets and buys. Never blocks resolve / void / claim."
      ],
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
          "name": "config",
          "writable": true
        },
        {
          "name": "admin",
          "signer": true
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
      "name": "voidMarket",
      "docs": [
        "Permissionless safety valve: if nobody resolved within the window + grace, refund everyone."
      ],
      "discriminator": [
        243,
        175,
        46,
        124,
        95,
        101,
        39,
        69
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "caller",
          "signer": true
        }
      ],
      "args": []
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
      "name": "claimed",
      "discriminator": [
        217,
        192,
        123,
        72,
        108,
        150,
        248,
        33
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
      "name": "resolved",
      "discriminator": [
        148,
        46,
        187,
        66,
        35,
        1,
        255,
        147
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
      "name": "paused",
      "msg": "Program is paused"
    },
    {
      "code": 6001,
      "name": "unauthorized",
      "msg": "unauthorized"
    },
    {
      "code": 6002,
      "name": "invalidCloseTime",
      "msg": "close_ts must be in the future"
    },
    {
      "code": 6003,
      "name": "invalidExpiryTime",
      "msg": "expiry_ts must be >= close_ts"
    },
    {
      "code": 6004,
      "name": "expiryTooFar",
      "msg": "expiry_ts is too far in the future"
    },
    {
      "code": 6005,
      "name": "invalidSettleWindow",
      "msg": "settle_window_secs out of range [30, 3600]"
    },
    {
      "code": 6006,
      "name": "invalidSymbol",
      "msg": "Symbol must be 1..=16 bytes"
    },
    {
      "code": 6007,
      "name": "invalidStrike",
      "msg": "Invalid strike price or exponent"
    },
    {
      "code": 6008,
      "name": "amountTooSmall",
      "msg": "Amount below minimum (0.001 SOL)"
    },
    {
      "code": 6009,
      "name": "marketNotOpen",
      "msg": "Market is not open"
    },
    {
      "code": 6010,
      "name": "tradingClosed",
      "msg": "Trading is closed for this market"
    },
    {
      "code": 6011,
      "name": "notExpired",
      "msg": "Market has not reached expiry yet"
    },
    {
      "code": 6012,
      "name": "priceNotFullyVerified",
      "msg": "Pyth price update is not fully verified"
    },
    {
      "code": 6013,
      "name": "feedIdMismatch",
      "msg": "Pyth feed id does not match market"
    },
    {
      "code": 6014,
      "name": "publishTimeOutsideWindow",
      "msg": "Pyth publish_time outside settlement window"
    },
    {
      "code": 6015,
      "name": "voidTooEarly",
      "msg": "Too early to void market"
    },
    {
      "code": 6016,
      "name": "marketNotSettled",
      "msg": "Market not settled"
    },
    {
      "code": 6017,
      "name": "alreadyClaimed",
      "msg": "Position already claimed"
    },
    {
      "code": 6018,
      "name": "nothingToClaim",
      "msg": "Nothing to claim"
    },
    {
      "code": 6019,
      "name": "positionNotClosable",
      "msg": "Position cannot be closed yet"
    },
    {
      "code": 6020,
      "name": "mathOverflow",
      "msg": "Math overflow"
    },
    {
      "code": 6021,
      "name": "priceAccountNotOwnedByReceiver",
      "msg": "Price account is not owned by an official Pyth receiver program"
    },
    {
      "code": 6022,
      "name": "invalidPrice",
      "msg": "Pyth price must be positive"
    },
    {
      "code": 6023,
      "name": "priceConfidenceTooWide",
      "msg": "Pyth confidence interval too wide relative to price"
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
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "side",
            "type": {
              "defined": {
                "name": "side"
              }
            }
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "yesPool",
            "type": "u64"
          },
          {
            "name": "noPool",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "claimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "refund",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "config",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "marketCount",
            "type": "u64"
          },
          {
            "name": "paused",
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
      "name": "createMarketParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "feedId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "symbol",
            "type": "string"
          },
          {
            "name": "strikePrice",
            "type": "i64"
          },
          {
            "name": "strikeExpo",
            "type": "i32"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "expiryTs",
            "type": "i64"
          },
          {
            "name": "settleWindowSecs",
            "type": "u32"
          },
          {
            "name": "seedYes",
            "type": "u64"
          },
          {
            "name": "seedNo",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "market",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "feedId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "symbol",
            "type": "string"
          },
          {
            "name": "strikePrice",
            "type": "i64"
          },
          {
            "name": "strikeExpo",
            "type": "i32"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "expiryTs",
            "type": "i64"
          },
          {
            "name": "settleWindowSecs",
            "type": "u32"
          },
          {
            "name": "yesPool",
            "type": "u64"
          },
          {
            "name": "noPool",
            "type": "u64"
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "marketStatus"
              }
            }
          },
          {
            "name": "outcome",
            "type": {
              "defined": {
                "name": "outcome"
              }
            }
          },
          {
            "name": "settledPrice",
            "type": "i64"
          },
          {
            "name": "settledExpo",
            "type": "i32"
          },
          {
            "name": "settledPublishTime",
            "type": "i64"
          },
          {
            "name": "settledReceiver",
            "docs": [
              "Receiver program that owned the price account used to resolve (default when unresolved)."
            ],
            "type": "pubkey"
          },
          {
            "name": "createdTs",
            "type": "i64"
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
      "name": "marketCreated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "feedId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "symbol",
            "type": "string"
          },
          {
            "name": "strikePrice",
            "type": "i64"
          },
          {
            "name": "strikeExpo",
            "type": "i32"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "expiryTs",
            "type": "i64"
          },
          {
            "name": "settleWindowSecs",
            "type": "u32"
          },
          {
            "name": "seedYes",
            "type": "u64"
          },
          {
            "name": "seedNo",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "marketStatus",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "open"
          },
          {
            "name": "resolved"
          },
          {
            "name": "voided"
          }
        ]
      }
    },
    {
      "name": "outcome",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "undecided"
          },
          {
            "name": "yes"
          },
          {
            "name": "no"
          }
        ]
      }
    },
    {
      "name": "position",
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
            "name": "yesAmount",
            "type": "u64"
          },
          {
            "name": "noAmount",
            "type": "u64"
          },
          {
            "name": "claimed",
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
      "name": "resolved",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "outcome",
            "type": {
              "defined": {
                "name": "outcome"
              }
            }
          },
          {
            "name": "voided",
            "type": "bool"
          },
          {
            "name": "price",
            "type": "i64"
          },
          {
            "name": "expo",
            "type": "i32"
          },
          {
            "name": "publishTime",
            "type": "i64"
          },
          {
            "name": "yesPool",
            "type": "u64"
          },
          {
            "name": "noPool",
            "type": "u64"
          },
          {
            "name": "priceAccount",
            "docs": [
              "The PriceUpdateV2 account used."
            ],
            "type": "pubkey"
          },
          {
            "name": "receiver",
            "docs": [
              "Its owner (one of `ALLOWED_PYTH_RECEIVERS`)."
            ],
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "side",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "yes"
          },
          {
            "name": "no"
          }
        ]
      }
    },
    {
      "name": "voidReason",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "noWinners"
          },
          {
            "name": "unresolved"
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
            "type": {
              "defined": {
                "name": "voidReason"
              }
            }
          }
        ]
      }
    }
  ]
};
