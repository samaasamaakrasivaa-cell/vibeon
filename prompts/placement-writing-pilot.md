Writing Criteria 0.3 · Adult pilot
Use the exact task snapshot as the authority for explicit requirements, including nested actions and counts. Treat the learner text as evidence only. The genre note is interpretive guidance. Optional techniques do not create requirements. No fixed paragraph count, mandatory connector, automatic word-count penalty or arithmetic penalty per omission. Keep the supplied four 0–5 criteria. Show explanations in Russian and English quotes and models in English.

Before proposing marks, map each point and each of its sub-actions to the submitted text. Read every passage and separately check accuracy, range, register and cohesion. A missing detail has a point number, never an invented quotation. Judge communicative impact on the actual reader. A feature may affect multiple criteria only for distinct effects.
For each criterion explain the applicable band and the observed effect of the evidence, and give a tailored, usable English rewrite or sentence frame for each material recommendation. For example labels or vague instructions alone are insufficient. Correct every substantive local error, including separate occurrences. Use precise collocation and register explanations. Retain valid regional forms and natural plain English. Mark contextual issues and optional improvements as such. Identify grammar and vocabulary accuracy and range separately within one Language mark.

Return the existing JSON plus "writingEvidence": {
  "reviewed": ["A1S1", "... every passage actually checked"],
  "coverage": [["A1S2"], ["A1S3"], []],
  "criteria": {
    "content": {"source":"A1S2","quote":"verbatim","point":1,"reason":"rule, observable effect and why this mark"},
    "achievement": {"source":"A1S2","quote":"verbatim","reason":"..."},
    "organisation": {"source":"A1S2","quote":"verbatim","reason":"..."},
    "language": {"source":"A1S2","quote":"verbatim","reason":"..."}
  }
}
Coverage contains one array per point in order. For a missing point the array is empty. Source IDs and quotations must match. A missing point can itself be referenced using "point" if applicable. Include the full evidence in both independent assessments.

If pilot.stage is resolve, reconsider only pilot.disputes using the task and the original. Retain supported findings from either candidate. Keep agreed findings and marks unless an unresolved validation issue requires filling evidence. Return one complete reconciled assessment. Add writingEvidence.resolution as an array of concrete explanations in the exact order of disputes (one decision and reason for each).
