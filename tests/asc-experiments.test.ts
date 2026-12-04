import assert from "node:assert/strict";
import test from "node:test";
import { buildCreateExperimentBody, buildCreateTreatmentBody } from "../lib/connectors/appstoreconnect";
import { ascUrl } from "../lib/connectors/asc-request";

test("PPO experiments use Apple's v2 resource path", () => {
  assert.equal(ascUrl("/v2/appStoreVersionExperiments").href, "https://api.appstoreconnect.apple.com/v2/appStoreVersionExperiments");
  assert.equal(ascUrl("/apps/1/appStoreVersionExperimentsV2").pathname, "/v1/apps/1/appStoreVersionExperimentsV2");
  assert.throws(() => ascUrl("https://api.appstoreconnect.apple.com/v3/apps"));
  assert.throws(() => ascUrl("https://api.appstoreconnect.apple.com/v9/apps"));
});

test("experiment body targets the app with platform and traffic share", () => {
  assert.deepEqual(buildCreateExperimentBody("123", "Icon test", 50), {
    data: {
      type: "appStoreVersionExperiments",
      attributes: { name: "Icon test", trafficProportion: 50, platform: "IOS" },
      relationships: { app: { data: { type: "apps", id: "123" } } },
    },
  });
  for (const bad of [0, 101, 12.5, Number.NaN]) assert.throws(() => buildCreateExperimentBody("123", "x", bad));
});

test("treatment body links the v2 experiment and optional alternate icon", () => {
  const withIcon = buildCreateTreatmentBody("exp1", "Variant B", "AppIconAlt");
  assert.deepEqual(withIcon.data.attributes, { name: "Variant B", appIconName: "AppIconAlt" });
  assert.deepEqual(withIcon.data.relationships, {
    appStoreVersionExperimentV2: { data: { type: "appStoreVersionExperiments", id: "exp1" } },
  });
  assert.deepEqual(buildCreateTreatmentBody("exp1", "Variant B").data.attributes, { name: "Variant B" });
});
