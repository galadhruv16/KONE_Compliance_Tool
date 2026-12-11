import {
  GadComparisonFinding,
  GadFindingCounts,
  GadMs2Classification,
  GadMs2Verdict,
} from '../../../types/gad.js';

export const SUPPLY_LINE_IMPACT_KEYS = new Set<string>([
  'safety_code',
  'kone_product_type',
  'rated_load',
  'num_persons',
  'rated_speed',
  'travel',
  'stops_floors',
  'floors_stops',
  'accel_rate',
  'car_entrances',
  'landing_door_type',
  'door_width',
  'door_height',
  'car_internal_height',
  'car_internal_width',
  'car_internal_depth',
  'car_type',
  'car_area',
  'car_guide_rails',
  'car_buffers',
  'car_deco_allowance',
  'cwt_sling',
  'cwt_guide_rails',
  'cwt_buffers',
  'drive_system',
  'control_system',
  'machine_type',
  'traction_sheave_dia',
  'undercut_angle',
  'roping_arrangement',
  'suspension_ropes',
  'osg_car',
  'osg_rope_car',
  'balancing_factor',
  'car_mass_k_t',
  'main_supply_voltage',
  'frequency',
  'riser_fuses',
  'riser_fuses_lighting',
  'nominal_line_current',
  'max_rms_current',
  'main_fuses',
  'lighting_fuses',
  'thermal_losses',
  'motor_output_power',
  'motor_rpm',
  'max_starts_per_hour',
  'short_circuit_mains',
  'short_circuit_lighting',
  'en81_row_1',
  'en81_row_2',
  'en81_row_3',
  'en81_row_4',
  'en81_row_5',
  'en81_row_6',
  'en81_row_7',
  'en81_row_8',
  'en81_row_9',
  'en81_row_10',
  'shaft_headroom_sh',
  'pit_depth_ph',
  'car_height_ch',
  'car_width_bb',
  'car_depth_dd',
  'shaft_width_ww',
  'shaft_depth_wd',
  'door_clear_width_ll',
  'door_clear_height_hh',
  'door_raw_height_hr',
  'door_raw_width_lr',
  'guide_rail_dbg',
  'handrail',
  'false_ceiling',
  'finish_spec',
  'fireman_switch',
  'signalization_hardware',
  // M / S / L Sheet Description-of-Items & geometry keys
  'item_1_button',
  'item_2_display',
  'item_3_faceplate',
  'item_1_floor_decoration',
  'item_2_roof',
  'item_3_car_door',
  'item_4_front_wall',
  'item_5_side_wall',
  'item_6_rear_wall',
  'item_7_car_operating_panel',
  'item_8_skirting',
  'item_9_handrail',
  'item_10_mirror',
  'item_11_ventilation_hole',
  'item_1_display',
  'item_1_1_display',
  'item_2_intercom',
  'item_4_key_switch',
  'item_5_faceplate',
  'item_6_top_panel',
  'item_7_mini_usb',
  'item_8_equipment_mark',
  'cop_wall_position',
  'ceiling_trap_door',
  'cop_main_width_mm',
  'cop_ext_width_mm',
  'cop_lower_plate_width_mm',
  'cop_ext_display_width_mm',
]);

export const BOM_IMPACT_REGEX =
  /\b(SH|PH|CH|BB|DD|WW|WD|LL|HH|LR|HR|DBG|LOAD|SPEED|TRAVEL|STOPS?|HANDRAIL|CEILING|FINISH|FIREMAN|FRD|DCS|DOP|COP|LOP|LCS|LCI|HLI|KDS|(?:LANDING\s*|CAR\s*)?DOOR\s*(?:TYPE|WIDTH|HEIGHT|FINISH|MODEL|OPENING|SIZE)|CAR\s*HEIGHT|MACHINE|DRIVE|ADD|REMOVE|ROSE\s*GOLD|DOT\s*MATRIX|TRAP\s*DOOR)\b/i;

export const LOCAL_POSITION_ONLY_REGEX =
  /\b(left\s*side|right\s*side|on\s*left|on\s*right|wall\s*filling|masonry|builder\s*work|site\s*note|illumination|pit\s*clean)\b/i;

export const CROSS_SHEET_POINTER_REGEX =
  /\b(comments?\s+as\s+per|refer\s+(?:comments?|n[o0][lt]e|sheet|page|tower|drawing)|see\s+sheet)\b/i;

export function classifySpecKeyMs2(canonicalKey: string | null): GadMs2Classification {
  if (canonicalKey && SUPPLY_LINE_IMPACT_KEYS.has(canonicalKey)) {
    return 'SUPPLY_LINE_IMPACT';
  }
  return 'REQUIRES_ENGINEERING_REVIEW';
}

export function classifyMarkupTextMs2(text: string): GadMs2Classification {
  const cleaned = text.trim();
  if (!cleaned || cleaned.length < 3 || CROSS_SHEET_POINTER_REGEX.test(cleaned)) {
    return 'REQUIRES_ENGINEERING_REVIEW';
  }
  if (BOM_IMPACT_REGEX.test(cleaned)) {
    return 'SUPPLY_LINE_IMPACT';
  }
  if (LOCAL_POSITION_ONLY_REGEX.test(cleaned)) {
    return 'LOCAL_CONSTRUCTION_ONLY';
  }
  return 'REQUIRES_ENGINEERING_REVIEW';
}

export function computeVerdictFromFindings(findings: GadComparisonFinding[]): {
  findingCounts: GadFindingCounts;
  ms2Verdict: GadMs2Verdict;
} {
  let supplyLineImpact = 0;
  let localConstructionOnly = 0;
  let requiresReview = 0;

  for (const f of findings) {
    const eff = f.signOff ? f.signOff.effectiveClassification : f.classification;
    if (eff === 'SUPPLY_LINE_IMPACT') supplyLineImpact += 1;
    else if (eff === 'LOCAL_CONSTRUCTION_ONLY') localConstructionOnly += 1;
    else requiresReview += 1;
  }

  let ms2Verdict: GadMs2Verdict = 'CLEAR_WITH_LOCAL_NOTES';
  if (supplyLineImpact > 0) {
    ms2Verdict = 'BLOCKED';
  } else if (requiresReview > 0) {
    ms2Verdict = 'REQUIRES_REVIEW';
  }

  return {
    findingCounts: {
      supplyLineImpact,
      localConstructionOnly,
      requiresReview,
    },
    ms2Verdict,
  };
}
