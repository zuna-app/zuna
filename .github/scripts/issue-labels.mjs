// The platform labels for an issue opened from one of the forms in .github/ISSUE_TEMPLATE, from
// what was picked under its "Where" question. The body is whatever its author wrote, so only an
// option the forms offer, matched whole, gives a label. Prints them comma-separated, or nothing.
//
//   ISSUE_BODY="…" node .github/scripts/issue-labels.mjs

const QUESTIONS = ["Where does it happen?", "Where?"];

const LABELS = {
  "Desktop app on Windows": "desktop",
  "Desktop app on Linux": "desktop",
  "Desktop app on macOS": "desktop",
  "Desktop app": "desktop",
  "The plugin API": "desktop",
  "Web app": "web",
  "iPhone or iPad": "ios",
  "iPhone and iPad": "ios",
  "The server": "server",
  "zuna-bot": "bot",
};

export function labelsFor(body) {
  const labels = new Set();
  // A form's answer is its question as a third-level heading, a blank line, and the options
  // picked, joined with ", ", none of which has a comma of its own.
  for (const section of body.replace(/\r\n/g, "\n").split(/^### /m).slice(1)) {
    const [question, ...rest] = section.split("\n");
    if (!QUESTIONS.includes(question.trim())) continue;
    for (const option of rest.join("\n").trim().split(", ")) {
      const label = LABELS[option.trim()];
      if (label) labels.add(label);
    }
  }
  return [...labels].sort();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.stdout.write(labelsFor(process.env.ISSUE_BODY ?? "").join(","));
}
