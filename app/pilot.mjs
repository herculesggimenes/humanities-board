// Pin the existing continuous human pilot. No wildcard or expiring permit carries over.
export const pilotPermit = "continuous:dpl_7dyNznKGNrvnBh2Yg2GQLoPsHxW4:5c0b9aee02434f943c0b647d761c2e9d78692e65";
export const permit = "{humanities}:active:v1";

export function pilotMain() {
  return process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production" &&
    process.env.VERCEL_GIT_COMMIT_REF === "main" && process.env.DISCUSSION_ENABLED === "1" &&
    process.env.VERCEL_GIT_REPO_SLUG === "humanities-board" &&
    process.env.VERCEL_GIT_REPO_OWNER === "herculesggimenes" &&
    process.env.BOARD_PUBLIC_URL === "https://humanities-board.vercel.app/api/board" &&
    /^prj_[A-Za-z0-9]+$/.test(process.env.BOARD_PROJECT_ID ?? "") &&
    (!process.env.VERCEL_PROJECT_ID || process.env.VERCEL_PROJECT_ID === process.env.BOARD_PROJECT_ID) &&
    /^[a-z0-9.]+@gmail\.com$/.test(process.env.BOARD_TEST_GOOGLE_EMAIL ?? "");
}
