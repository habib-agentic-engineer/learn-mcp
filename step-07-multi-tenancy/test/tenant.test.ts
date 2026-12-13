import { describe, expect, it } from "vitest";
import { tenantEnvelopeSchema, tenantKey, tenantObjectName, toEnvelope, type TenantContext } from "../src/tenant";

const ctx: TenantContext = {
  userId: "user1",
  orgId: "orgA",
  role: "admin",
  tier: "shared",
  databaseBinding: null,
  requestId: "3f0d6c1e-8f5a-4b3e-9a55-0d6b1f2c4a10",
};

describe("tenantKey", () => {
  it("starts with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:orgA:settings");
    expect(tenantKey(ctx, "cache", "orders")).toBe("org:orgA:cache:orders");
  });

  it("gives two companies different names for the same thing", () => {
    expect(tenantKey({ orgId: "orgB" }, "settings")).not.toBe(tenantKey(ctx, "settings"));
  });

  it("refuses a part that could be read as two, or an empty one", () => {
    expect(() => tenantKey(ctx, "a:b")).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
    expect(() => tenantKey({ orgId: "orgA:settings" }, "x")).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names one person in one company", () => {
    expect(tenantObjectName(ctx)).toBe("org:orgA:user:user1");
    expect(tenantObjectName({ ...ctx, orgId: "orgB" })).not.toBe(tenantObjectName(ctx));
  });
});

describe("TenantEnvelope", () => {
  it("carries who the work is for, and no role or tier", () => {
    expect(toEnvelope(ctx)).toEqual({ orgId: "orgA", userId: "user1", requestId: ctx.requestId });
  });

  it("is refused when a field is missing or extra, such as a claimed role", () => {
    expect(tenantEnvelopeSchema.safeParse(toEnvelope(ctx)).success).toBe(true);
    expect(tenantEnvelopeSchema.safeParse({ userId: "user1", requestId: ctx.requestId }).success).toBe(false);
    expect(tenantEnvelopeSchema.safeParse({ ...toEnvelope(ctx), role: "admin" }).success).toBe(false);
  });
});
