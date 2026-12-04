#!/bin/zsh
# brand-lint: fails the build when a colour or a font is built outside the token file.
# The brand is locked (docs/design/TETHR_VISION.md, "Locked brand tokens"): colours and type come only
# from Tethr/Design/Tokens.swift (Ink, Tone, Typo, Display, Figure, Glyph, UIType). The marks in
# Tethr/Motion/Loops draw with alphas of those inks, so they may use colours built from the tokens.
#
# Runs as an Xcode build phase (prints file:line: error:) or by hand: scripts/brand-lint.sh
set -u
root="${SRCROOT:-${0:A:h:h}}"
cd "$root" || exit 1
fail=0

check() { # rule, pattern, files...
  local rule="$1" pattern="$2"; shift 2
  (( $# == 0 )) && return
  local hits
  hits=$(grep -nE "$pattern" "$@" 2>/dev/null)
  [[ -z "$hits" ]] && return
  print -r -- "$hits" | while IFS= read -r line; do
    local file=${line%%:*} rest=${line#*:}
    print -r -- "$root/$file:${rest%%:*}: error: brand-lint: $rule"
  done
  fail=1
}

swift=(${(f)"$(find Tethr -name '*.swift' ! -path 'Tethr/Design/Tokens.swift' | sort)"})
outside_marks=(${swift:#Tethr/Motion/Loops/*})

# Colours.
check "a colour built outside Tokens.swift; use Ink, Tone or a ColorSpec token" \
  'Color\((red|white|hue|uiColor|cgColor|hex|\.sRGB|\.displayP3|")|UIColor\((red|white|hue|named|hex|displayP3)|CGColor\(|#colorLiteral' "${outside_marks[@]}"
check "a system colour; use an Ink token" \
  '(Color|UIColor)\.(red|blue|green|orange|yellow|pink|purple|gray|grey|darkGray|lightGray|black|white|primary|secondary|cyan|mint|teal|indigo|brown|label|secondaryLabel|tertiaryLabel|system[A-Za-z]+)\b' "${outside_marks[@]}"
check "a system colour; use an Ink token" \
  '(\(|\[|, )\.(red|blue|green|orange|yellow|pink|purple|gray|black|white|cyan|mint|teal|indigo|brown|secondary|tertiary|quaternary)\b[^(]' "${outside_marks[@]}"
check "an alpha on a token; name the colour in Tokens.swift" \
  'Ink\.[A-Za-z0-9]+\.opacity\(|\.color\.opacity\(|\.(black|white)\.opacity\(' "${outside_marks[@]}"

# Type.
check "a font built outside Tokens.swift; use Typo, displayFont, figureFont or Glyph" \
  '\.system\(size:|Font\.system\(|Font\.custom|\.custom\(|UIFont\.(systemFont|boldSystemFont|italicSystemFont|monospacedSystemFont|monospacedDigitSystemFont|preferredFont)|UIFont\(name:' "${swift[@]}"
check "a text style set directly; use a Typo token" \
  '\.font\(\.(largeTitle|title|title2|title3|headline|subheadline|body|callout|footnote|caption|caption2|system)\b' "${swift[@]}"
check "a weight outside the brand (ultraLight to medium)" \
  '\.bold\(\)|\.fontWeight\(|weight: \.(bold|heavy|black)\b' "${swift[@]}"

# No bundled typefaces.
fonts=$(find Tethr -iname '*.ttf' -o -iname '*.otf' -o -iname '*.ttc' -o -iname '*.woff' -o -iname '*.woff2')
if [[ -n "$fonts" ]]; then
  print -r -- "$fonts" | while IFS= read -r f; do print -r -- "$root/$f:1: error: brand-lint: a bundled font file; tethr uses the system fonts"; done
  fail=1
fi
if grep -q 'UIAppFonts' project.yml Tethr/Info.plist 2>/dev/null; then
  print -r -- "$root/project.yml:1: error: brand-lint: UIAppFonts is set; tethr uses the system fonts"
  fail=1
fi

exit $fail
