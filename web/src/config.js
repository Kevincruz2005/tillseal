// web/config.json is written by the deploy script. Undefined until then.
export const config = Object.values(import.meta.glob("../config.json", { eager: true, import: "default" }))[0];
