// Live-run fix: pytest results (dotted module ids, lowercase req_001) were invisible to the verifier and the RTM.
import { expect, test } from "bun:test";
import { resultMatches } from "../src/rtm.ts";

test("REQ ↔ test result matching across runners and naming styles", () => {
  const files = ["qa/acceptance/test_req_001.py"];
  // pytest JUnit: classname is the dotted module path
  expect(resultMatches("qa.acceptance.test_req_001 > test_req_001_add_book_success", "REQ-001", files)).toBe(true);
  expect(resultMatches("qa.acceptance.test_other > test_add_book", "REQ-001", files)).toBe(false);
  // the REQ named in the test id, any separator; digits are bounded
  expect(resultMatches("tests.test_api > test_req_001_create", "REQ-001", [])).toBe(true);
  expect(resultMatches("REQ-001 adds a book", "REQ-001", [])).toBe(true);
  expect(resultMatches("tests.test_api > test_req0010_x", "REQ-001", [])).toBe(false);
  expect(resultMatches("tests.test_api > test_req_0012", "REQ-001", [])).toBe(false);
  // JS runners: file path in the id
  expect(resultMatches("src/books.test.ts > creates", "REQ-002", ["src/books.test.ts"])).toBe(true);
  expect(resultMatches("C:wqaacceptance\test_req_001.py::t", "REQ-001", files)).toBe(true);
});
