// Adapted from shadcn/ui registry/new-york-v4 (MIT). Keep native roots for legacy selectors.
import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { Slot } from 'radix-ui';
import { LoaderCircle } from 'lucide-react';

function cn(...values: ClassValue[]) {
  return twMerge(clsx(values));
}

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 [&_.lucide]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border border-solid border-input bg-card text-foreground hover:bg-accent',
        primary: 'border-0 bg-primary text-white hover:bg-primary/90',
        ghost: 'border-0 bg-transparent text-foreground hover:bg-accent',
      },
      size: { default: 'min-h-9 px-3 py-1.5', sm: 'min-h-8 px-2 text-xs', icon: 'size-9 p-0' },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

type ButtonProps = React.ComponentPropsWithoutRef<'button'> & VariantProps<typeof buttonVariants> & {
  asChild?: boolean;
  loading?: boolean;
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild, loading, children, ...props }, ref,
) {
  const Comp = asChild ? Slot.Root : 'button';
  // No default type: forms rely on implicit submit.
  return (
    <Comp ref={ref} data-slot="button" aria-busy={loading || undefined}
      className={cn(buttonVariants({ variant, size }), className)} {...props}>
      {loading && !asChild ? <><LoaderCircle aria-hidden="true" size={16} className="motion-safe:animate-spin" />{children}</> : children}
    </Comp>
  );
});

const field = 'min-w-0 rounded-md border border-solid border-input bg-card px-3 py-2 text-base md:text-sm text-foreground shadow-xs placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 transition-[color,box-shadow,border-color]';
const specialInput = /^(checkbox|radio|range|color|hidden|button|submit|reset|image)$/i;

export const Input = React.forwardRef<HTMLInputElement, React.ComponentPropsWithoutRef<'input'>>(
  function Input({ className, type, ...props }, ref) {
    return <input ref={ref} type={type} data-slot="input" className={cn(
      !specialInput.test(type ?? '') && [field, 'min-h-9 file:border-0 file:bg-transparent file:text-foreground file:font-medium'], className,
    )} {...props} />;
  },
);

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentPropsWithoutRef<'textarea'>>(
  function Textarea({ className, ...props }, ref) {
    return <textarea ref={ref} data-slot="textarea" className={cn(field, 'min-h-16 w-full', className)} {...props} />;
  },
);

// Retain the platform arrow, numeric size and multiple-selection behavior without a wrapper.
export const NativeSelect = React.forwardRef<HTMLSelectElement, React.ComponentPropsWithoutRef<'select'>>(
  function NativeSelect({ className, ...props }, ref) {
    return <select ref={ref} data-slot="native-select" className={cn(field, 'min-h-9 max-w-full', className)} {...props} />;
  },
);

export const Table = React.forwardRef<HTMLTableElement, React.ComponentPropsWithoutRef<'table'>>(
  function Table({ className, ...props }, ref) {
    return <table ref={ref} data-slot="table" className={cn('w-full caption-bottom text-sm tabular-nums', className)} {...props} />;
  },
);

export const Card = React.forwardRef<HTMLElement, React.ComponentPropsWithoutRef<'section'>>(
  function Card({ className, ...props }, ref) {
    return <section ref={ref} data-slot="card" className={cn('min-w-0 rounded-xl border border-solid border-border bg-card text-foreground shadow-sm', className)} {...props} />;
  },
);
