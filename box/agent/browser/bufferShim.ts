// The little of node's Buffer that the replay path touches (base64 and utf8), injected into the browser bundle as `Buffer`.
class B extends Uint8Array {
  toString(enc = "utf8"): string {
    if (enc === "base64") return btoa(Array.from(this, (c) => String.fromCharCode(c)).join(""));
    if (enc === "hex") return Array.from(this, (c) => c.toString(16).padStart(2, "0")).join("");
    return new TextDecoder().decode(this);
  }
}
export const Buffer = {
  from(data: string | ArrayLike<number>, enc = "utf8"): B {
    if (typeof data !== "string") return new B(Array.from(data));
    if (enc === "base64") return new B(Array.from(atob(data), (c) => c.charCodeAt(0)));
    if (enc === "hex") return new B((data.match(/../g) ?? []).map((h) => parseInt(h, 16)));
    return new B(new TextEncoder().encode(data));
  },
  byteLength: (s: string) => new TextEncoder().encode(s).length,
};
