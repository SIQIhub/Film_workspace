// Parameter controls copied from SIQI image-parameter-fields.tsx. The host owns values and request capabilities.
import { Input, InputNumber, Switch } from "antd";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Select } from "./siqi-select";
import { imageParameterAccepts, type ImageParameter, type ImageParameterValue } from "./image-parameters";
import "./image-size-picker.css";
export type { ImageParameter, ImageParameterValue } from "./image-parameters";

const parameterPopupContainer = (trigger: HTMLElement) => trigger.closest<HTMLElement>(".ant-popover") ?? document.body;

export function ImageParameterInput({
    field,
    value,
    disabled,
    inlineChoices = false,
    onChange,
}: {
    field: ImageParameter;
    value?: ImageParameterValue;
    disabled?: boolean;
    inlineChoices?: boolean;
    onChange: (value: ImageParameterValue | undefined) => void;
}) {
    const [draft, setDraft] = useState(value);
    const editing = useRef(false);
    useEffect(() => {
        if (!editing.current) setDraft(value);
    }, [value]);
    const changeDraft = (next: ImageParameterValue | undefined) => {
        setDraft(next);
        onChange(next);
    };
    const invalid = draft !== undefined && !imageParameterAccepts(field, draft);
    if (field.suggestions?.length) {
        return <SuggestedImageParameterInput field={field} value={value} disabled={disabled} onChange={onChange} />;
    }
    if (field.values?.length) {
        if (inlineChoices) {
            const ratios = field.encoding === "ratio" || (field.name === "size" && field.values.some((item) => typeof item === "string" && /^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/.test(item)));
            return (
                <div className="image-size-picker">
                    <div className={ratios ? "image-size-ratios" : "image-size-tiers"} role="group" aria-label={field.label}>
                        {field.values.map((option) => {
                            const dimensions = ratios && typeof option === "string" ? option.split(":").map(Number) : [];
                            const [width, height] = dimensions;
                            return (
                                <button type="button" key={`${typeof option}:${option}`} disabled={disabled} aria-pressed={value === option} onClick={() => onChange(option)}>
                                    {width > 0 && height > 0 ? <span aria-hidden="true" className="image-size-ratio-icon" style={{ width: 24 * Math.min(1, width / height), height: 24 * Math.min(1, height / width) }} /> : null}
                                    <span>
                                        {field.optionLabels?.[String(option)] ?? (option === "auto"
                                            ? field.name === "size"
                                                ? "自动尺寸"
                                                : field.name === "quality"
                                                  ? "自动质量"
                                                  : "自动"
                                            : typeof option === "boolean"
                                              ? option
                                                  ? "开启"
                                                  : "关闭"
                                              : field.name === "imageResolution"
                                                ? String(option).toUpperCase()
                                                : String(option))}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                    {!field.required && field.default === undefined && !field.resettable ? (
                        <button type="button" className="image-size-auto" disabled={disabled} aria-pressed={value === undefined} onClick={() => onChange(undefined)}>
                            跟随模型默认
                        </button>
                    ) : null}
                </div>
            );
        }
        return (
            <Select
                className="w-full"
                getPopupContainer={parameterPopupContainer}
                styles={{ popup: { root: { pointerEvents: "auto" } } }}
                ariaLabel={field.label}
                disabled={disabled}
                allowClear={!field.required}
                value={value === undefined ? undefined : String(value)}
                placeholder="跟随模型默认"
                options={field.values.map((v) => ({ value: String(v), label: field.optionLabels?.[String(v)] ?? (typeof v === "boolean" ? (v ? "开启" : "关闭") : String(v)) }))}
                onChange={(next) => onChange(field.values!.find((v) => String(v) === next))}
            />
        );
    }
    if (field.type === "boolean") return <Switch aria-label={field.label} disabled={disabled} checked={value === true} onChange={onChange} />;
    if (field.type === "integer" || field.type === "number")
        return (
            <InputNumber
                className="w-full"
                aria-label={field.label}
                disabled={disabled}
                value={typeof draft === "number" ? draft : null}
                status={invalid ? "error" : undefined}
                changeOnBlur={false}
                onFocus={() => {
                    editing.current = true;
                }}
                onBlur={() => {
                    editing.current = false;
                }}
                min={field.min}
                max={field.max}
                step={field.step ?? (field.type === "integer" ? 1 : undefined)}
                precision={field.type === "integer" ? 0 : undefined}
                placeholder="跟随模型默认"
                onChange={(next) => changeDraft(next ?? undefined)}
            />
        );
    return (
        <Input
            aria-label={field.label}
            disabled={disabled}
            value={typeof draft === "string" ? draft : ""}
            status={invalid ? "error" : undefined}
            maxLength={field.maxLength}
            placeholder="跟随模型默认"
            onFocus={() => {
                editing.current = true;
            }}
            onBlur={() => {
                editing.current = false;
            }}
            onChange={(event) => changeDraft(event.target.value || undefined)}
        />
    );
}

export function ImageParameterField({ field, value, onChange }: {
    field: ImageParameter;
    value?: ImageParameterValue;
    onChange: (value: ImageParameterValue | undefined) => void;
}) {
    const description = field.name === "size"
        ? field.description?.replace(/auto\s*或\s*宽\s*[x×*]\s*高\s*[，,]?\s*(?:例如|如)\s*\d+\s*[x×*]\s*\d+\s*[。.]?/gi, "").trim()
        : field.description;
    const max = field.max;
    const countVal = Number(value ?? field.default ?? 1);
    const quickCount = field.count && !field.values?.length && field.min === 1 && max !== undefined
        && Number.isInteger(max) && max >= 1 && (field.step === undefined || field.step === 1);
    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-medium">{quickCount ? "生成张数" : field.label}
                {field.resettable && <button type="button" className="text-xs opacity-60 hover:opacity-100" aria-label={`恢复${field.label}默认`} onClick={() => onChange(undefined)}>跟随模型默认</button>}
            </div>
            {quickCount ? <div className="grid grid-cols-4 gap-2">
                {Array.from({ length: Math.min(3, max) }, (_, i) => i + 1).map(count => (
                    <button key={count} type="button" aria-pressed={countVal === count} onClick={() => onChange(count)}
                        className="image-count-choice flex h-8 items-center justify-center rounded-full text-xs font-medium transition-colors duration-150 select-none">
                        {count}
                    </button>
                ))}
                {max >= 4 && <ImageCountStepper value={countVal} max={max} onChange={onChange} />}
            </div> : <ImageParameterInput field={field} inlineChoices={field.encoding !== "pixels"} value={value} onChange={onChange} />}
            {description && <p className="text-xs leading-relaxed text-text-muted">{description}</p>}
        </div>
    );
}

/** Text options are suggestions in the host, so choosing a suggestion must not remove free input. */
function SuggestedImageParameterInput({ field, value, disabled, onChange }: {
    field: ImageParameter;
    value?: ImageParameterValue;
    disabled?: boolean;
    onChange: (value: ImageParameterValue | undefined) => void;
}) {
    const [editingCustom, setEditingCustom] = useState(false);
    const suggestions = field.suggestions ?? [];
    const selected = suggestions.findIndex((item) => item === value);
    const custom = editingCustom || (value !== undefined && selected < 0);
    return (
        <div className="space-y-2">
            <Select
                className="w-full"
                getPopupContainer={parameterPopupContainer}
                styles={{ popup: { root: { pointerEvents: "auto" } } }}
                ariaLabel={field.label}
                disabled={disabled}
                allowClear={!field.required}
                value={custom ? "custom" : selected < 0 ? undefined : String(selected)}
                placeholder="跟随模型默认"
                options={[...suggestions.map((item, index) => ({ value: String(index), label: field.optionLabels?.[String(item)] ?? String(item) })), { value: "custom", label: "自定义" }]}
                onChange={(next) => {
                    setEditingCustom(next === "custom");
                    if (next !== "custom") onChange(next === undefined ? undefined : suggestions[Number(next)]);
                }}
            />
            {custom ? <ImageParameterInput field={{ ...field, suggestions: undefined, values: undefined, label: `${field.label} · 自定义` }} value={value} disabled={disabled} onChange={onChange} /> : null}
        </div>
    );
}

function ImageCountStepper({ value, max, onChange }: { value: number; max: number; onChange: (value: number) => void }) {
    const isSelected = value >= 4;
    const [draftValue, setDraftValue] = useState(() => (value >= 4 ? String(value) : "4"));

    useEffect(() => {
        if (value >= 4) {
            setDraftValue(String(value));
        }
    }, [value]);

    const handleSelectThis = () => {
        const num = Math.max(1, Math.min(max, parseInt(draftValue, 10) || 4));
        onChange(num);
    };

    const handleStepUp = (e: React.MouseEvent) => {
        e.stopPropagation();
        const base = value >= 4 ? value : parseInt(draftValue, 10) || 4;
        const next = Math.min(max, base + 1);
        setDraftValue(String(next));
        onChange(next);
    };

    const handleStepDown = (e: React.MouseEvent) => {
        e.stopPropagation();
        const base = value >= 4 ? value : parseInt(draftValue, 10) || 4;
        const next = Math.max(1, base - 1);
        setDraftValue(String(next));
        onChange(next);
    };

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        setDraftValue(e.target.value);
    };

    const handleInputBlur = (e: React.FocusEvent<HTMLInputElement>) => {
        const num = Math.max(1, Math.min(max, parseInt(e.target.value, 10) || 4));
        setDraftValue(String(num));
        onChange(num);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
            e.currentTarget.blur();
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            const base = value >= 4 ? value : parseInt(draftValue, 10) || 4;
            const next = Math.min(max, base + 1);
            setDraftValue(String(next));
            onChange(next);
        } else if (e.key === "ArrowDown") {
            e.preventDefault();
            const base = value >= 4 ? value : parseInt(draftValue, 10) || 4;
            const next = Math.max(1, base - 1);
            setDraftValue(String(next));
            onChange(next);
        }
    };

    return (
        <div
            className="image-count-choice group relative flex h-8 items-center overflow-hidden rounded-full border text-xs transition-colors cursor-pointer select-none"
            data-selected={isSelected}
            onClick={handleSelectThis}
        >
            <input
                type="text"
                inputMode="numeric"
                aria-label="自定义生成张数"
                value={draftValue}
                onChange={handleInputChange}
                onBlur={handleInputBlur}
                onKeyDown={handleKeyDown}
                onFocus={(e) => {
                    e.currentTarget.select();
                    if (value < 4) {
                        handleSelectThis();
                    }
                }}
                className="w-full min-w-0 flex-1 bg-transparent pl-2 pr-0.5 text-center font-medium text-xs outline-none text-foreground"
            />
            <div className="flex flex-col h-full w-4.5 shrink-0 border-l justify-center items-center divide-y border-border/60">
                <button
                    type="button"
                    tabIndex={-1}
                    onClick={handleStepUp}
                    disabled={value >= max && isSelected}
                    className="flex flex-1 w-full items-center justify-center hover:bg-black/15 dark:hover:bg-white/15 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                    title="增加 1 张"
                    aria-label="增加 1 张"
                >
                    <ChevronUp className="size-2.5 opacity-70" />
                </button>
                <button
                    type="button"
                    tabIndex={-1}
                    onClick={handleStepDown}
                    disabled={value <= 1 && isSelected}
                    className="flex flex-1 w-full items-center justify-center hover:bg-black/15 dark:hover:bg-white/15 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                    title="减少 1 张"
                    aria-label="减少 1 张"
                >
                    <ChevronDown className="size-2.5 opacity-70" />
                </button>
            </div>
        </div>
    );
}
