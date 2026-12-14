import { SiteNavbar } from '@/components/site-navbar';

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--cb-surface)] text-[var(--cb-ink)] transition-colors duration-200">
      <SiteNavbar />
      {children}
    </div>
  );
}
