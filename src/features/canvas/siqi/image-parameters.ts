// SIQI parameter types and validation with host metadata extensions.
export type ImageParameterValue = string | number | boolean;
export type ImageParameter = {
    name: string;
    label: string;
    type: "string" | "number" | "integer" | "boolean";
    description?: string;
    values?: ImageParameterValue[];
    /** Native channel labels; values remain exact declared API values or adapter tokens. */
    optionLabels?: Record<string, string>;
    /** Suggested values do not constrain a free-form text field. */
    suggestions?: ImageParameterValue[];
    /** Opt in only for native, contiguous integer output counts. */
    count?: boolean;
    resettable?: boolean;
    min?: number;
    max?: number;
    step?: number;
    maxLength?: number;
    default?: ImageParameterValue;
    required?: boolean;
    pricing?: boolean;
    binding?: string;
    encoding?: "pixels" | "ratio";
    models?: string[];
    enabled?: boolean;
};

export function imageParameterAccepts(field: ImageParameter, value: unknown): value is ImageParameterValue {
    if (field.type === "string" && (typeof value !== "string" || (field.maxLength !== undefined && value.length > field.maxLength))) return false;
    if (field.type === "boolean" && typeof value !== "boolean") return false;
    if (field.type === "number" || field.type === "integer") {
        if (typeof value !== "number" || !Number.isFinite(value) || (field.type === "integer" && !Number.isInteger(value))) return false;
        if ((field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) return false;
        if (field.step) {
            const steps = (value - (field.min ?? 0)) / field.step;
            if (Math.abs(steps - Math.round(steps)) > 1e-8) return false;
        }
    }
    return !field.values?.length || field.values.includes(value as ImageParameterValue);
}

