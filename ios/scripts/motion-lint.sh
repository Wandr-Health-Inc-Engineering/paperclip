#!/bin/zsh
# motion-lint: fails the build when motion is typed outside Tethr/Motion.
# Curves, durations, delays, transitions built by hand, haptic generators and Reduce Motion checks live
# in Tethr/Motion (docs/design/TETHR_VISION.md). Screens use Motion tokens (`.motion`, `withMotion`),
# the transitions (`.rise`, `.fold`, `.swap`, ...) and `Haptic`.
#
# UI is never sequenced by sleeping. A sleep that is a real timer (polling, a debounce, a notice after a
# while) says so on its line with `// timer:`. A known sleep still to be removed says `MOTION-DEBT` and
# is reported as a warning; the count must reach zero by the end of phase 2.
#
# Runs as an Xcode build phase (prints file:line: error:) or by hand: scripts/motion-lint.sh
set -u
root="${SRCROOT:-${0:A:h:h}}"
cd "$root" || exit 1
fail=0

emit() { # level, rule, grep lines
  [[ -z "$3" ]] && return
  print -r -- "$3" | while IFS= read -r line; do
    local file=${line%%:*} rest=${line#*:}
    print -r -- "$root/$file:${rest%%:*}: $1: motion-lint: $2"
  done
}

check() { # rule, pattern, files...
  local rule="$1" pattern="$2"; shift 2
  (( $# == 0 )) && return
  local hits
  hits=$(grep -nE "$pattern" "$@" 2>/dev/null)
  [[ -z "$hits" ]] && return
  emit error "$rule" "$hits"
  fail=1
}

# Screens, the app and the design system; the motion system itself and the data layer are exempt.
files=(${(f)"$(find Tethr -name '*.swift' ! -path 'Tethr/Motion/*' ! -path 'Tethr/API/*' | sort)"})

check "a curve or duration typed outside Tethr/Motion; use a Motion token (.motion / withMotion)" \
  'withAnimation\b|\.animation\(|Animation\.|\.spring\(|\.interactiveSpring|\.bouncy\b|\.snappy\b|\.smooth\b|\.ease(In|Out|InOut)\b|\.linear\(|\.repeatForever|\.delay\(' "${files[@]}"
check "Core Animation or UIKit animation outside Tethr/Motion; loops live in Tethr/Motion/Loops" \
  'CABasicAnimation|CAKeyframeAnimation|CASpringAnimation|CAAnimationGroup|UIView\.animate|UIViewPropertyAnimator|TimelineView\(\.animation' "${files[@]}"
check "a transition built by hand; use .rise, .riseBlur, .fold, .swap, .edgePanel or opensFromSource" \
  'AnyTransition|\.combined\(with:|\.transition\(\.(move|scale|offset|push|slide|asymmetric|blurReplace)' "${files[@]}"
check "a haptic generator outside Tethr/Motion; use Haptic" \
  'UIImpactFeedbackGenerator|UINotificationFeedbackGenerator|UISelectionFeedbackGenerator|\.sensoryFeedback\(' "${files[@]}"
check "Reduce Motion read directly; use @Environment(\\.motionMode) or MotionMode.current" \
  'accessibilityReduceMotion|isReduceMotionEnabled' "${files[@]}"

sideways=(${files:#Tethr/Design/Components.swift})
check "a horizontal ScrollView built by hand; use SidewaysScroll (it only moves when its content is wider)" \
  'ScrollView\(\.horizontal|ScrollView\(\[\.horizontal' "${sideways[@]}"

# A motion that sequences the next one waits on `animate` / `withMotion(..., completion:)`, which
# also go on by a deadline: SwiftUI's own report of an animation's end can be lost (a row scrolled
# away, the app in the background), and a step waiting on it alone never comes.
everywhere=(${(f)"$(find Tethr -name '*.swift' ! -path 'Tethr/Motion/Motion.swift' | sort)"})
check "an animation's end awaited from SwiftUI alone; use animate(_:lasting:) or withMotion(..., completion:)" \
  'completionCriteria|\.onAnimationCompleted' "${everywhere[@]}"

sleeps=$(grep -nE 'Task\.sleep|asyncAfter|Timer\.(scheduledTimer|publish)' "${files[@]}" 2>/dev/null)
if [[ -n "$sleeps" ]]; then
  emit error "UI sequenced by sleeping; animate with completion, or mark a real timer with // timer:" \
    "$(print -r -- "$sleeps" | grep -v '// timer:' | grep -v 'MOTION-DEBT')"
  [[ -n "$(print -r -- "$sleeps" | grep -v '// timer:' | grep -v 'MOTION-DEBT')" ]] && fail=1
  emit warning "MOTION-DEBT: a sleep that sequences the UI, still to be removed" \
    "$(print -r -- "$sleeps" | grep 'MOTION-DEBT')"
fi

exit $fail
