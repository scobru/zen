import { cryptoErr, cbOk } from "./err.js";
import { decapsulatePq } from "./pq/index.js";

async function decapsulate(capsule, pair, cb, opt) {
  try {
    if (typeof cb === "object" && cb !== null && opt === undefined) {
      opt = cb;
      cb = undefined;
    }
    const res = await decapsulatePq(capsule, pair, opt);
    return cbOk(cb, res);
  } catch (e) {
    return cryptoErr(e, cb);
  }
}

export { decapsulate };
export default decapsulate;
