import "server-only";

// Enrol only at a server-owned boundary. Never derive the reader from an env flag.
const switches = {
  checkpoints: "ASSESSMENT_CHECKPOINTS",
  placement: "ASSESSMENT_PLACEMENT",
  writing38: "ASSESSMENT_WRITING38",
  speaking4: "ASSESSMENT_SPEAKING4",
  lessons: "ASSESSMENT_LESSONS",
} as const;
type Profile = keyof typeof switches;
export function newAssessmentVersion(profile: Profile) {
  return process.env[switches[profile]] === "v1.3" ? "v1.3" as const : undefined;
}
export function readOnlyAssessment(profile: Profile, version: unknown) {
  return version != null && version !== newAssessmentVersion(profile);
}
export function frozenCheckpoint(snapshot?: { definition: { assessmentVersion?: string } } | null) {
  return readOnlyAssessment("checkpoints", snapshot?.definition.assessmentVersion);
}
