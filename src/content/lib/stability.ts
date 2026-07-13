// Design §4: reject machine-generated ids/classes so selectors survive rebuilds.

// Framework hash prefixes/patterns for CSS-in-JS, CSS modules, scoped styles.
const HASHED_CLASS = [
  /^css-[a-z0-9]+$/i, // emotion/chakra
  /^sc-[a-zA-Z]+$/, // styled-components
  /^jsx-\d+$/, // styled-jsx
  /^emotion-\d+$/,
  /^svelte-[a-z0-9]+$/,
  /^_.+_[a-z0-9]{4,}(_\d+)?$/, // CSS modules: _button_x8f2k_1
  // Trailing hash: MuiButton-root-x9d2f1. The final dash-separated segment must
  // be 6+ alphanumerics MIXING letters and digits, so semantic suffixes
  // ("btn-primary") and Tailwind numeric scales ("text-red-500") stay accepted.
  /-(?=[a-z0-9]{6,}$)(?=[a-z0-9]*\d)(?=[0-9]*[a-z])[a-z0-9]+$/i,
]

const GENERATED_ID = [
  /^ember\d+$/,
  /:r[0-9a-z]*:/, // React useId
  /^(react|downshift|headlessui)-/,
  /^radix-/,
]

// High-entropy token: long, mixes letters+digits, no separators — likely a hash.
function looksHighEntropy(s: string): boolean {
  return s.length >= 8 && !/[-_]/.test(s) && /\d/.test(s) && /[a-z]/i.test(s)
}

export function isStableClass(c: string): boolean {
  return !HASHED_CLASS.some((re) => re.test(c)) && !looksHighEntropy(c)
}

export function isStableId(id: string): boolean {
  return !GENERATED_ID.some((re) => re.test(id)) && !looksHighEntropy(id)
}
