#!/bin/zsh
# safety-lint: fails the build when code reaches outside the places that keep tethr safe and plain.
#
#  - The network is LiveBackend.swift alone (the phone gate allows exactly its routes; gate tests
#    check them). Nothing else opens a connection, loads a page or an image, or reads a URL's bytes,
#    and only TethrApp.swift opens a link (after asking: link confirmation).
#  - Settings live in AppModel.swift (UserDefaults) and secrets in the Keychain helper (Format.swift).
#  - No debug output (it could carry what tethr said or a secret), no force casts or `try!`, no
#    DispatchQueue (the stores are main-actor; time is a Motion token or a `// timer:` sleep), no
#    force unwraps in the network layer.
#  - Words: the product is "tethr" in anything shown (except the "00 Tethr" folder's real name and
#    the gate's header), no emoji, no mono capitals outside the design system.
#  - Every sheet confirms links (`.linkConfirmation()`), and every pushed page leaves the dock's room.
#
# Runs as an Xcode build phase (prints file:line: error:) or by hand: scripts/safety-lint.sh
set -u
root="${SRCROOT:-${0:A:h:h}}"
cd "$root" || exit 1
fail=0

emit() { # rule, grep lines
  [[ -z "$2" ]] && return
  print -r -- "$2" | while IFS= read -r line; do
    local file=${line%%:*} rest=${line#*:}
    print -r -- "$root/$file:${rest%%:*}: error: safety-lint: $1"
  done
  fail=1
}

check() { # rule, pattern, files...
  local rule="$1" pattern="$2"; shift 2
  (( $# == 0 )) && return
  # Comment lines don't count.
  emit "$rule" "$(grep -nE "$pattern" "$@" 2>/dev/null | grep -vE '^[^:]+:[0-9]+:[[:space:]]*//' | grep -v '// lint: allowed')"
}

all=(${(f)"$(find Tethr -name '*.swift' | sort)"})
except() { # files to leave out of $all
  local out=("${all[@]}") f
  for f in "$@"; do out=(${out:#$f}); done
  print -rl -- "${out[@]}"
}

check "a connection, web page, image load or URL read outside LiveBackend.swift (the gate allows only its routes)" \
  'URLSession|URLRequest|NWConnection|WebSocket|AsyncImage|WKWebView|SFSafariViewController|Data\(contentsOf:|String\(contentsOf:' \
  ${(f)"$(except Tethr/API/LiveBackend.swift)"}
check "a link opened outside TethrApp.swift (links are confirmed there first)" \
  'UIApplication\.shared\.open|openURL\(' ${(f)"$(except Tethr/App/TethrApp.swift)"}
check "a setting stored outside AppModel.swift" \
  'UserDefaults|@AppStorage|@SceneStorage' ${(f)"$(except Tethr/App/AppModel.swift)"}
check "the keychain used outside the Keychain helper (Support/Format.swift)" \
  'SecItem(Add|Update|Delete|CopyMatching)' ${(f)"$(except Tethr/Support/Format.swift)"}
check "debug output (it could carry what tethr said, or a secret)" \
  '(^|[^A-Za-z_.])(print|debugPrint|NSLog|os_log|dump)\(|Logger\(' "${all[@]}"
check "a force cast or try!" 'try!|[^?]as! ' "${all[@]}"
check "DispatchQueue (the stores are main-actor; time is a Motion token or a // timer: sleep)" 'DispatchQueue' "${all[@]}"
check ".foregroundColor is old; use .foregroundStyle" '\.foregroundColor\(' "${all[@]}"
check "a force unwrap in the network layer" \
  '[]A-Za-z0-9_)]!([].[),[:space:]]|$)' Tethr/API/LiveBackend.swift Tethr/API/Models.swift Tethr/API/Backend.swift
emit "the product is \"tethr\", lowercase, in anything shown" \
  "$(grep -nE '"[^"]*\b(Tethr|TETHR)\b' "${all[@]}" | grep -vE '00 Tethr|X-Tethr-|// lint: allowed')"
check "mono capitals (Eyebrow) outside the design system" \
  'Eyebrow\(|Typo\.eyebrow|\.textCase\(\.uppercase\)' ${(f)"$(except Tethr/Design/Components.swift Tethr/Motion/Gallery/MotionGallery.swift)"}

# No emoji anywhere in the app's source or its plist and project.
emoji=$(perl -CSD -ne 'print "$ARGV:$.\n" if /\p{Emoji_Presentation}|\x{FE0F}/; close ARGV if eof' "${all[@]}" project.yml Tethr/Info.plist 2>/dev/null)
emit "an emoji (tethr's words are plain)" "$emoji"

# Every sheet confirms links before leaving the app.
sheets=$(awk '
  FNR == 1 { pending = 0 }
  /\.(sheet|fullScreenCover)\(/ { pending = FNR; file = FILENAME }
  pending && /\.linkConfirmation\(\)/ { pending = 0 }
  pending && FNR - pending > 15 { print file ":" pending; pending = 0 }
' "${all[@]}")
emit "a sheet without .linkConfirmation() within 15 lines (a link in it would open without asking)" "$sheets"

# Every pushed page leaves room for the dock.
pushes=$(grep -nE 'navigationDestination\(|NavigationLink \{|NavigationLink\(destination' "${all[@]}" | grep -v 'dockRoom()' | grep -v '// lint: allowed')
emit "a pushed page without .dockRoom() (the dock would cover its end)" "$pushes"

exit $fail
