// Generated from contracts/catalog/calculation-functions.json. Do not edit by hand.
export const calculationFunctionsV1 = {
  "contract_version": "1.0",
  "catalog": {
    "id": "https://littlepress.ai/catalogs/calculation-functions",
    "version": "1.0"
  },
  "capability": "local-calculation-v1",
  "limits": {
    "max_nodes": 64,
    "max_depth": 8,
    "max_calls_per_evaluation": 1024,
    "max_safe_integer": 9007199254740991
  },
  "rounding": "nearest-half-away-from-zero",
  "functions": [
    {
      "name": "parseInteger",
      "arguments": {
        "value": "integer-source"
      },
      "return_type": "integer"
    },
    {
      "name": "add",
      "arguments": {
        "left": "rational",
        "right": "rational"
      },
      "return_type": "rational"
    },
    {
      "name": "subtract",
      "arguments": {
        "left": "rational",
        "right": "rational"
      },
      "return_type": "rational"
    },
    {
      "name": "multiply",
      "arguments": {
        "left": "rational",
        "right": "rational"
      },
      "return_type": "rational"
    },
    {
      "name": "divide",
      "arguments": {
        "left": "rational",
        "right": "rational"
      },
      "return_type": "rational"
    },
    {
      "name": "roundMinor",
      "arguments": {
        "value": "rational"
      },
      "return_type": "integer"
    },
    {
      "name": "formatMoney",
      "arguments": {
        "minor": "rational",
        "currency": "currency"
      },
      "return_type": "string"
    }
  ],
  "currencies": {
    "CNY": {
      "minor_digits": 2
    }
  },
  "literal_arguments": {
    "divide": {
      "right": [
        100,
        10000
      ]
    }
  }
} as const;
