const card = document.getElementById("text-adapters-card");
export const adapterKinds = JSON.parse(card.dataset.kinds);
export const inactiveFlag = card.dataset.inactiveFlag;
export const adapterFlags = new Set([inactiveFlag]);
for (const spec of Object.values(adapterKinds)) {
  adapterFlags.add(spec.scaled);
  if (spec.unit) adapterFlags.add(spec.unit);
}

export function legacyAdapterFlags(options) {
  return Object.keys(options ?? {}).filter((flag) => {
    const value = options[flag];
    return adapterFlags.has(flag) && value !== false && value != null && value !== "";
  }).sort();
}

export function hasAdapterFiles(settings) {
  return (Array.isArray(settings?.lora_adapters) && settings.lora_adapters.length > 0)
    || legacyAdapterFlags(settings?.provider_options).some((flag) => flag !== inactiveFlag);
}
