import { supabase } from "@/lib/supabase";

export const MAX_FILE_MB = 10;

export type VoucherFile = {
  id: string;
  voucher_id: string;
  file_path: string;
  file_name: string;
  content_type: string | null;
  size_bytes: number | null;
  created_at: string;
};

// Phone photos are several MB. Shrink them to 1600px JPEG before upload so
// they are quick on a slow connection; PDFs and anything else go as they are.
export async function prepareFile(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bmp, 0, 0, w, h);
    const blob: Blob | null = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.8));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

// Returns the names of the files that did not make it.
export async function uploadVoucherFiles(voucherId: string, files: File[]): Promise<string[]> {
  const failed: string[] = [];
  for (const f of files) {
    try {
      const p = await prepareFile(f);
      if (p.size > MAX_FILE_MB * 1024 * 1024) throw new Error("File too large");
      const safe = p.name.replace(/[^A-Za-z0-9._-]+/g, "_");
      const path = `vouchers/${voucherId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safe}`;
      const { error: upErr } = await supabase.storage
        .from("fin-docs")
        .upload(path, p, { contentType: p.type || "application/octet-stream" });
      if (upErr) throw upErr;
      const { error } = await supabase.from("fin_voucher_files").insert({
        voucher_id: voucherId,
        file_path: path,
        file_name: f.name,
        content_type: p.type || null,
        size_bytes: p.size,
      });
      if (error) {
        await supabase.storage.from("fin-docs").remove([path]);
        throw error;
      }
    } catch {
      failed.push(f.name);
    }
  }
  return failed;
}

// The bucket is private, so a file opens through a link that expires.
export async function openVoucherFile(path: string) {
  const w = window.open("", "_blank");
  const { data } = await supabase.storage.from("fin-docs").createSignedUrl(path, 3600);
  if (data?.signedUrl && w) w.location.href = data.signedUrl;
  else if (w) w.close();
}

export async function deleteVoucherFile(d: VoucherFile) {
  await supabase.storage.from("fin-docs").remove([d.file_path]);
  await supabase.from("fin_voucher_files").delete().eq("id", d.id);
}
