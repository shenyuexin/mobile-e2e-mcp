import type { VisualJudgeInput } from "@mobile-e2e-mcp/contracts";

/** Shared structured prompt for VLM judge providers. */
export function buildJudgePromptShared(input: VisualJudgeInput): string {
  const questionLines = input.questions.map((question) => {
    const parts = [
      `- id: ${question.id}`,
      `kind: ${question.kind}`,
      `question: ${question.prompt}`,
    ];
    if (question.choices?.length) {
      parts.push(`choices: ${question.choices.join(", ")}`);
    }
    return parts.join("\n  ");
  });
  return [
    "You are a strict visual judge for mobile/desktop UI screenshots.",
    "Answer each question from the screenshot(s) only. Return ONLY a JSON object:",
    '{"verdicts":[{"id":"<question id>","answer":<boolean|string|number>,"confidence":<0..1>,"rationale":"<short reason>"}]}',
    "For boolean questions answer true/false. For choice questions answer one of the listed choices exactly.",
    "For score questions answer a number in [0..1].",
    ...(input.context ? [`Context: ${input.context}`] : []),
    "Questions:",
    ...questionLines,
  ].join("\n");
}
