import { traced } from "../../agent-trace";
import { view, submit } from "../../hosted-board";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = traced("human.view", view);
export const POST = traced("human.submit", submit);
