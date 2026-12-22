# Data conventions

Wrightery stores every record as a JSON document. These rules decide how a record stores a choice.

## Choices are numbers

A field that holds one option from a fixed list, such as a status, stores a whole number. The number's label lives in the documentation, and apps show the label. Renaming a label never changes stored data.

- `0` is a normal value. A list with several options uses it for the default option.
- Two opposite states use `1` and `-1`, for example active and disabled.
- An on/off field also stores `1` for on and `-1` for off, never `true` or `false`. If it ever needs a third state, the new state simply gets a new number.
- A field with no value is left out of the JSON. It is never stored as `0`, `null` or an empty string.

## Member and organization status

| `status` | Meaning |
| --- | --- |
| `1` | Active |
| `-1` | Disabled. Sign-in, keys and calls are refused |
| Not present | Active |

A positive status can be used and a negative one cannot. Any other value is refused. An invitation that has not been accepted is marked `pending: 1`.

## Names stay words

Record types, such as `entityName` and `entityType`, are names and stay words. So do standard identifiers such as HTTP methods, language codes and time zones.
