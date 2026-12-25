function buildParams(prefix, obj, add) {
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => {
      if (/\[\]$/.test(prefix)) {
        add(prefix, v);
      } else {
        const key = `${prefix}[${typeof v === 'object' && v !== null ? i : ''}]`;
        buildParams(key, v, add);
      }
    });
  } else if (obj !== null && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      buildParams(`${prefix}[${k}]`, v, add);
    }
  } else {
    add(prefix, obj);
  }
}

export function jqueryParam(obj) {
  const parts = [];
  const add = (key, value) => {
    const val = value === null || value === undefined ? '' : String(value);
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(val)}`);
  };

  if (obj && typeof obj === 'object') {
    for (const [key, value] of Object.entries(obj)) {
      if (value === undefined) continue;
      buildParams(key, value, add);
    }
  }

  return parts.join('&').replace(/%20/g, '+');
}
