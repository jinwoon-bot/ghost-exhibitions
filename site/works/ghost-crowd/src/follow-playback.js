const holdLead = 0.14;

export function followPlayback(time, requested, cues) {
  if (time >= cues.turnRight) {
    return { phase: "turn-right", direction: "right", rate: 1.45 };
  }
  if (time >= cues.left) {
    const rate = requested === "right" ? 2.6 : time >= cues.turnRight - holdLead ? 0 : 0.9;
    return { phase: "wave-left", direction: "left", rate };
  }
  if (time >= cues.turnLeft) {
    return { phase: "turn-left", direction: "left", rate: 1.45 };
  }
  const rate = requested === "left" ? 2.6 : time >= cues.turnLeft - holdLead ? 0 : 0.9;
  return { phase: "wave-right", direction: "right", rate };
}
