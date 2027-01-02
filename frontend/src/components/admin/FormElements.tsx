import { useId } from 'react';
import React from 'react';

export function FormInput({ label, ...props }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="mb-3">
      <label htmlFor={props.id ?? id} className="block text-sm font-medium mb-1 text-text-secondary">{label}</label>
      <input
        id={id}
        {...props}
        className="w-full border border-bg-accent bg-bg-surface text-text-primary rounded-xl px-4 py-2.5 focus:border-primary-500 focus:outline-none transition-colors"
      />
    </div>
  );
}

export function FormSelect({ label, children, ...props }: { label: string; children: React.ReactNode } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <div className="mb-3">
      <label htmlFor={props.id ?? id} className="block text-sm font-medium mb-1 text-text-secondary">{label}</label>
      <select
        id={id}
        {...props}
        className="w-full border border-bg-accent bg-bg-surface text-text-primary rounded-xl px-4 py-2.5 focus:border-primary-500 focus:outline-none transition-colors"
      >
        {children}
      </select>
    </div>
  );
}
