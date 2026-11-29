// node --test scripts/room-gif/answer.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { answerProblems } from "./answer.mjs";

const QUESTION = "What are his highlights?";
// facts.html's highlights as the live site has them
const FACTS = `<ul class="highlights">
        <li><b>6 months</b> from scratch to a scaled multi-agent platform at a German automotive OEM (2025)</li>
        <li><b>25x</b> Azure usage growth for customer platform teams within six months (2022–2025)</li>
        <li><b>2,500+</b> participants a year in my workshops, hackathons and trainings (2022–2025)</li>
        <li><a href="https://azure-samples.github.io/github-copilot-hands-on/" target="_blank" rel="noopener"><b>1,000s</b> of developers have used the GitHub Copilot Customer Workshop I created (since 2024)</a></li>
        <li><b>20+</b> hires as lead technical interviewer at Microsoft (2022–2025)</li>
      </ul>`;
const problems = (text, more = {}) => answerProblems({ q: QUESTION, text, ...more }, FACTS, QUESTION);

test("answers that restate the highlights pass", () => {
  for (const text of [
    // the answer on film
    "His highlights include 6 months from scratch to a scaled multi-agent platform at a German automotive OEM (2025), 25x Azure usage growth for customer platform teams within six months (2022–2025), 2,500+ participants a year in his workshops, and 1,000s of developers using the GitHub Copilot Customer Workshop [1].",
    "His highlights include: 20+ hires as lead technical interviewer at Microsoft (2022–2025) and 2,500+ participants a year in his workshops (2022–2025), and 1,000s of developers have used the GitHub Copilot Customer Workshop he created [1].",
  ]) {
    assert.deepEqual(problems(text), [], text);
  }
});

test("answers that move, swap, cut into or add words fail", () => {
  for (const text of [
    "His highlights include 2,500+ workshops a year [1].",
    "His highlights include 25x customer platform teams within six months [1].",
    "His highlights include 1,000s of developers have used the GitHub Copilot [1].",
    "His highlights include 6 months from scratch to a scaled multi-agent platform at BMW (2025) [1].",
    "His highlights include 6 months from scratch to a scaled multi-agent platform at a German automotive OEM (2022–2025) [1].",
    "His highlights include 2.5x Azure usage growth for customer platform teams [1].",
    "His highlights include 2,500+ participants a year in his workshops. He also won the World Cup [1].",
    "His highlights include [1].",
    "Jeffrey won the World Cup in 2014 [1].",
  ]) {
    assert.notDeepEqual(problems(text), [], text);
  }
  const ok = "His highlights include 20+ hires as lead technical interviewer at Microsoft (2022–2025) [1].";
  assert.deepEqual(problems(ok), []);
  assert.notDeepEqual(problems(ok, { q: "What is his current role?" }), []);
  assert.notDeepEqual(problems(ok, { refused: true }), []);
});
