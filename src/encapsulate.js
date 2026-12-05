import { cryptoErr, cbOk } from "./err.js";
import { encapsulatePq } from "./pq/index.js";

async function encapsulate(peer, cb, opt) {
  try {
    if (typeof cb === "object" && cb !== null && opt === undefined) {
      opt = cb;
      cb = undefined;
    }
    const res = await encapsulatePq(peer, opt);
    return cbOk(cb, res);
  } catch (e) {
    return cryptoErr(e, cb);
  }
}

export { encapsulate };
export default encapsulate;
