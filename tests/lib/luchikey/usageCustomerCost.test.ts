import { describe, expect, it } from "vitest";
import {
  customerCachePrices,
  customerCostSnapshot,
  customerCostsUnknown,
} from "@/lib/luchikey/usageCustomerCost";

const baseLog = {
  serviceTier: "priority",
  billingTier: "priority",
  totalCost: 0.01,
  actualCost: 0,
  cacheReadTokens: 1000,
  cacheReadCost: 0.0003,
  cacheCreationTokens: 500,
  cacheCreationCost: 0.001,
  cacheCreation: { m5: 500, h1: 0, m30: 0, h12: 0 },
};

describe("usageCustomerCost", () => {
  it("validates free_fast v2 snapshot and cache_cost_details", () => {
    const log = {
      ...baseLog,
      customerCostDetails: {
        version: 2,
        free_fast: true,
        free_ultrafast: false,
        input_cost: 0.005,
        output_cost: 0.0037,
        image_input_cost: 0,
        image_output_cost: 0,
        cache_creation_cost: 0.001,
        cache_read_cost: 0.0003,
        total_cost: 0.01,
        actual_cost: 0,
        multiplier: 0,
        cache_cost_details: [
          { kind: "read", tokens: 1000, unit_price: 0.3 },
          { kind: "write_5m", tokens: 500, unit_price: 2.0 },
        ],
        image_minimum_charge: null,
        image_minimum_charge_adjustment: null,
        probe_penalty: null,
      },
    };
    expect(customerCostSnapshot(log)).not.toBeNull();
    expect(customerCostsUnknown(log)).toBe(false);
    expect(customerCachePrices(log)).toEqual([
      { kind: "read", tokens: 1000, unitPrice: 0.3 },
      { kind: "write_5m", tokens: 500, unitPrice: 2.0 },
    ]);
  });

  it("validates v3 standard minimum charge and v4 probe_penalty", () => {
    const v3Min = {
      ...baseLog,
      serviceTier: "standard",
      billingTier: "standard",
      totalCost: 0.05,
      actualCost: 0.05,
      customerCostDetails: {
        version: 3,
        free_fast: false,
        free_ultrafast: false,
        input_cost: 0.01,
        output_cost: 0,
        image_input_cost: 0,
        image_output_cost: 0,
        cache_creation_cost: 0,
        cache_read_cost: 0,
        total_cost: 0.05,
        actual_cost: 0.05,
        multiplier: 1,
        image_minimum_charge: 0.05,
        image_minimum_charge_adjustment: 0.04,
        probe_penalty: null,
      },
    };
    expect(customerCostSnapshot(v3Min)).not.toBeNull();

    const v4Probe = {
      ...baseLog,
      totalCost: 0.02,
      actualCost: 0.05,
      customerCostDetails: {
        version: 4,
        free_fast: false,
        free_ultrafast: false,
        input_cost: 0.01,
        output_cost: 0.01,
        image_input_cost: 0,
        image_output_cost: 0,
        cache_creation_cost: 0,
        cache_read_cost: 0,
        total_cost: 0.02,
        actual_cost: 0.05,
        multiplier: 1,
        image_minimum_charge: null,
        image_minimum_charge_adjustment: null,
        probe_penalty: {
          minimum_charge: 0.05,
          adjustment: 0.03,
          actual_cost: 0.05,
          original_output_tokens: 10,
          billing_output_tokens: 100,
          output_token_price: 15,
        },
      },
    };
    expect(customerCostSnapshot(v4Probe)).not.toBeNull();
  });

  it("marks invalid snapshot as unknown", () => {
    const bad = {
      ...baseLog,
      customerCostDetails: {
        version: 99,
        free_fast: false,
        free_ultrafast: false,
        input_cost: 0,
        output_cost: 0,
        image_input_cost: 0,
        image_output_cost: 0,
        cache_creation_cost: 0,
        cache_read_cost: 0,
        total_cost: 0.01,
        actual_cost: 0,
        multiplier: 1,
        image_minimum_charge: null,
        image_minimum_charge_adjustment: null,
        probe_penalty: null,
      },
    };
    expect(customerCostSnapshot(bad)).toBeNull();
    expect(customerCostsUnknown(bad)).toBe(true);
  });
});
