import { createBoostPlugin } from "../../../../dist/index.js";

export default createBoostPlugin({
  defaultProfile: "standard",
  enforcement: "block",
  blockWritesBeforeExecute: true,
  minReviewPerspectives: 2,
  criticEnabled: true,
});
