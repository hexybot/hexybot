import { practice } from "../src/practice.ts";
import { fixture } from "./practice-fixture.ts";

const { operator, plan, cleanup } = fixture();
try {
  console.log(JSON.stringify(await practice(plan, operator), null, 2));
} finally {
  cleanup();
}
