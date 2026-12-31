# LAB (byte copy): silence is red. A run of the piece with no counter line, no hit (or nothing compared, or a plant nobody caught) fails.
bc_gate() { # <mode> <stats-file> <dir with the run's output>
  local line; line=$(grep '^scriptc bytecopy:' "$2" 2>/dev/null | tail -n 1)
  case "$1" in
    1) [[ "$line" =~ \ hit=[1-9] ]] || { echo "BCGATE RED: no hit ($line)"; return 1; } ;;
    audit) [[ "$line" =~ \ compared=[1-9] ]] || { echo "BCGATE RED: nothing compared ($line)"; return 1; }; grep -rqa 'bytecopy audit:' "$3" && { echo "BCGATE RED: the audit found a difference"; return 1; } ;;
    plant) grep -rqa 'bytecopy audit:' "$3" || { echo "BCGATE RED: the planted byte was not caught"; return 1; }; echo "BCGATE: planted byte caught"; return 0 ;;
    *) return 0 ;;
  esac
  echo "BCGATE ok: $line"
}
tc_gate() { # <mode> <stats-file> <dir with the run's output>
  local line; line=$(grep '^scriptc turncopy:' "$2" 2>/dev/null | tail -n 1)
  case "$1" in
    1) [[ "$line" =~ \ hit=[1-9] ]] || { echo "TCGATE RED: no hit ($line)"; return 1; } ;;
    audit) [[ "$line" =~ \ compared=[1-9] ]] || { echo "TCGATE RED: nothing compared ($line)"; return 1; }; grep -rqaE 'turncopy audit: .*\(position [0-9]+, [0-9]+ bytes\)' "$3" && { echo "TCGATE RED: the audit found a difference"; return 1; } ;;
    plant) grep -rqaE 'turncopy audit: .*\(position [0-9]+, [0-9]+ bytes\)' "$3" || { echo "TCGATE RED: the planted byte was not caught"; return 1; }; echo "TCGATE: planted byte caught"; return 0 ;;
    *) return 0 ;;
  esac
  echo "TCGATE ok: $line"
}
