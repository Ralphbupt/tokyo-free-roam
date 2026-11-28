#!/bin/bash
# Run one headless Blender job with a watchdog: kill if RSS > 12 GB or wall time > 15 min.
# Usage: brun.sh <logfile> <blender args...>
LOG="$1"; shift
if pgrep -f "Blender.app/Contents/MacOS/Blender" >/dev/null; then echo "another Blender is running; refusing"; exit 2; fi
START=$(date +%s)
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup "$@" >"$LOG" 2>&1 &
PID=$!
PEAK=0; KILLED=""
while kill -0 $PID 2>/dev/null; do
  RSS=$(ps -o rss= -p $PID 2>/dev/null | tr -d ' ')
  RSS=${RSS:-0}
  # physical footprint (includes Metal/GPU allocations, which rss may miss), in KB
  FP=$(top -l 1 -pid $PID -stats mem 2>/dev/null | tail -1 | tr -d ' +-')
  case "$FP" in *G) FP=$(echo "${FP%G} * 1048576" | bc | cut -d. -f1);; *M) FP=$(echo "${FP%M} * 1024" | bc | cut -d. -f1);; *K) FP=${FP%K};; *) FP=0;; esac
  [ "${FP:-0}" -gt "$RSS" ] && RSS=$FP
  [ "$RSS" -gt "$PEAK" ] && PEAK=$RSS
  NOW=$(date +%s)
  if [ "$RSS" -gt 12582912 ]; then KILLED="memory ($RSS KB)"; kill -9 $PID; break; fi
  if [ $((NOW-START)) -gt 900 ]; then KILLED="time"; kill -9 $PID; break; fi
  sleep 0.5
done
wait $PID 2>/dev/null; CODE=$?
END=$(date +%s)
echo "exit=$CODE wall=$((END-START))s peakRSS=$((PEAK/1024))MB ${KILLED:+KILLED by $KILLED}" | tee -a "$LOG"
