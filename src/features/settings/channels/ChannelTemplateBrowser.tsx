import { useId, useState } from 'react';
import { ArrowLeft, CircleHelp, Search } from 'lucide-react';
import { UiButton, UiField, UiSelect, UiModal } from '@/components/ui';
import { suppliers, supplierProfile, type Supplier } from '@/features/channels/presets/suppliers';
import type { ChannelProfileV2 } from '@/features/channels/domain/profile';
import { ChannelTemplateHelp } from './ChannelTemplateHelp';
import { ChannelTemplateConnection } from './ChannelTemplateConnection';

export function ChannelTemplateBrowser({ onChoose }: { onChoose(profile: ChannelProfileV2, credential: string): void }) {
  const [help, setHelp] = useState(false);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState<Supplier | null>(null);
  const [service, setService] = useState('');
  const [plan, setPlan] = useState('');
  const listId = useId();
  const matches = suppliers.filter(item => `${item.name} ${item.services.map(s => s.name).join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  const choose = (supplier: Supplier) => {
    setSelected(supplier); setService(supplier.services[0].id); setPlan(supplier.plans?.[0].id ?? ''); setOpen(false);
  };
  if (selected) {
    const profile = supplierProfile(selected, service, plan || undefined);
    return <div className="space-y-4">
      <div className="flex items-center justify-between"><UiButton variant="ghost" icon={<ArrowLeft />} onClick={() => setSelected(null)}>更换厂商</UiButton><UiButton variant="ghost" icon={<CircleHelp />} onClick={() => setHelp(true)}>接入指南</UiButton></div>
      <div className="flex gap-4">
        {selected.services.length > 1 && <UiField label="服务"><UiSelect aria-label="服务" value={service} onChange={event => setService(event.target.value)}>{selected.services.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</UiSelect></UiField>}
        {selected.plans && <UiField label="套餐"><UiSelect aria-label="套餐" value={plan} onChange={event => setPlan(event.target.value)}>{selected.plans.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</UiSelect></UiField>}
      </div>
      <UiModal isOpen={help} title={`${selected.name} · 接入指南`} onClose={() => setHelp(false)} widthClassName="w-[760px]"><ChannelTemplateHelp profile={profile} /></UiModal>
      <ChannelTemplateConnection key={profile.id} template={profile} onChoose={onChoose} />
    </div>;
  }
  return <div className="space-y-4">
    <h3 className="text-base font-semibold">选择厂商或本地服务</h3>
    <div className="relative" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <label className="ui-input flex items-center gap-2 px-3"><Search size={16} />
        <input role="combobox" aria-label="搜索厂商或本地服务" aria-expanded={open} aria-controls={listId}
          aria-autocomplete="list" aria-activedescendant={open && matches[active] ? `${listId}-${active}` : undefined}
          placeholder="搜索厂商或本地服务" className="min-w-0 flex-1 bg-transparent py-2 outline-none"
          value={query} onFocus={() => setOpen(true)} onChange={event => { setQuery(event.target.value); setActive(0); setOpen(true); }}
          onKeyDown={event => {
            if (event.key === 'Escape') setOpen(false);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); setActive(index => Math.max(0, Math.min(matches.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))); }
            if (event.key === 'Enter' && open && matches[active]) { event.preventDefault(); choose(matches[active]); }
          }} />
      </label>
      {open && <div id={listId} role="listbox" aria-label="厂商列表" className="absolute z-20 mt-2 max-h-96 w-full overflow-auto rounded-xl border border-line bg-panel p-2 shadow-xl" style={{ background: 'var(--surface, #1e1e1e)' }}>
        {(['官方厂商', '聚合平台', '自定义渠道'] as const).map(group => <div key={group} role="group" aria-label={group}>
          {matches.some(item => item.group === group) && <div className="px-3 py-2 text-xs text-text-muted">{group}</div>}
          {matches.filter(item => item.group === group).map(item => { const index = matches.indexOf(item); return <button type="button" key={item.id} id={`${listId}-${index}`} role="option" aria-selected={active === index}
            className="flex w-full items-center rounded-lg px-3 py-2 text-left text-sm hover:bg-(--hover)" style={active === index ? { background: 'var(--hover)' } : undefined}
            onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => choose(item)}>{item.name}</button>; })}
        </div>)}
        {!matches.length && <p className="p-3 text-sm text-text-muted">没有匹配的厂商</p>}
      </div>}
    </div>
  </div>;
}
