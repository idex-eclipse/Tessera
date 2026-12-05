/** Settings for the two manual extruder moves; firmware retraction has separate Klipper state. */
export interface ManualExtrusionSettings {
  extrudeLength: number;
  extrudeSpeed: number;
  retractLength: number;
  retractSpeed: number;
}

/**
 * Builds a relative manual E move from the settings for the selected action.
 * @param direction 1 to extrude or -1 to retract.
 * @param settings Positive lengths in mm and speeds in mm/s.
 * @returns The Klipper script with feed rate converted to mm/min.
 */
export function manualExtrusionGcode(direction: 1 | -1, settings: ManualExtrusionSettings): string {
  const length = direction === 1 ? settings.extrudeLength : settings.retractLength;
  const speed = direction === 1 ? settings.extrudeSpeed : settings.retractSpeed;
  return `M83\nG1 E${direction * length} F${Math.round(speed * 60)}`;
}
