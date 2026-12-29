import type { Metadata } from "next";
import "./globals.css";
import Nav from "./nav";
import SectionTabs from "./section-tabs";
import AccessGate from "./access-gate";
import { StoreProvider } from "./store-context";
import { AuthProvider } from "./auth-context";
import { LanguageProvider } from "./language-context";

export const metadata: Metadata = {
  title: "Finance",
  description: "Accounting for the Edu Baby House POS",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="bg-white text-slate-900">
        <LanguageProvider>
          <AuthProvider>
            <StoreProvider>
              <Nav />
              <main className="sm:ml-56 print:ml-0 print:px-0 px-4 sm:px-6 pb-16 overflow-x-hidden">
                <AccessGate>
                  <SectionTabs />
                  {children}
                </AccessGate>
              </main>
            </StoreProvider>
          </AuthProvider>
        </LanguageProvider>
      </body>
    </html>
  );
}
