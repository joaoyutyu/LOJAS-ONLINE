import { createClient } from "npm:@supabase/supabase-js@2";

const PHOTO_BUCKET = "ad-photos";
const PENDING_PHOTO_BUCKET = "moderation-pending-photos";
const MAX_PHOTOS = 3;
const MAX_PHOTO_SIZE = 5 * 1024 * 1024;
const MAX_REQUEST_SIZE = 17 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, accept, content-type",
};

class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function getDefaultKey(name: string) {
  const value = Deno.env.get(name);
  if (value) return value;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    return typeof keys.default === "string" ? keys.default : "";
  } catch {
    return "";
  }
}

function getPublishableKey() {
  const value = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (value) return value;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
    return typeof keys.default === "string" ? keys.default : "";
  } catch {
    return "";
  }
}

function imageExtension(mimeType: string) {
  return mimeType === "image/jpeg" ? "jpg" : mimeType.split("/")[1];
}

function hasValidImageSignature(bytes: Uint8Array, mimeType: string) {
  if (mimeType === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === "image/png") {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
      bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (mimeType === "image/webp") {
    return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  }
  if (mimeType === "image/gif") {
    const signature = String.fromCharCode(...bytes.slice(0, 6));
    return signature === "GIF87a" || signature === "GIF89a";
  }
  return false;
}

function ownedPhotoPath(url: string, userId: string, supabaseUrl: string, bucket = PHOTO_BUCKET) {
  try {
    const parsed = new URL(url);
    const prefix = `/storage/v1/object/public/${bucket}/${userId}/`;
    if (parsed.origin !== new URL(supabaseUrl).origin || !parsed.pathname.startsWith(prefix)) return null;
    const path = parsed.pathname.slice(`/storage/v1/object/public/${bucket}/`.length);
    return path.split("/").includes("..") ? null : path;
  } catch {
    return null;
  }
}

async function removeStorageFiles(
  client: ReturnType<typeof createClient>,
  bucket: string,
  paths: string[],
) {
  const uniquePaths = [...new Set(paths)];
  if (!uniquePaths.length) return;
  const { error } = await client.storage.from(bucket).remove(uniquePaths);
  if (error) throw new HttpError(500, "Não foi possível remover todas as fotos do anúncio.");
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (request.method !== "POST") return jsonResponse({ error: "Use POST para publicar um anúncio." }, 405);

  let adminClient: ReturnType<typeof createClient> | null = null;
  let uploadedPaths: string[] = [];
  try {
    const authorization = request.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) {
      throw new HttpError(401, "Entre na sua conta para publicar ou editar anúncios.");
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")?.replace(/\/+$/, "");
    const publishableKey = getPublishableKey();
    const serviceRoleKey = getDefaultKey("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !publishableKey || !serviceRoleKey) {
      throw new HttpError(503, "A função de publicação não está configurada corretamente.");
    }

    const userClient = createClient(supabaseUrl, publishableKey, {
      global: { headers: { Authorization: authorization } },
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });
    const { data: userData, error: authError } = await userClient.auth.getUser();
    if (authError || !userData.user) throw new HttpError(401, "Sua sessão expirou. Entre novamente.");
    const userId = userData.user.id;

    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });

    if (request.headers.get("content-type")?.includes("application/json")) {
      let payload: Record<string, unknown>;
      try {
        payload = await request.json();
      } catch {
        throw new HttpError(400, "A solicitação está inválida.");
      }
      if (payload.action !== "delete-ad" || typeof payload.adId !== "string" || !UUID_PATTERN.test(payload.adId)) {
        throw new HttpError(400, "A solicitação de exclusão é inválida.");
      }
      const { data: ad, error: adError } = await adminClient
        .from("ads")
        .select("id,user_id,image_url,image_urls")
        .eq("id", payload.adId)
        .eq("user_id", userId)
        .maybeSingle();
      if (adError) throw new HttpError(500, "Não foi possível carregar o anúncio selecionado.");
      if (!ad) throw new HttpError(404, "O anúncio não existe ou não pertence à sua conta.");

      const { data: queueEntry, error: queueError } = await adminClient
        .from("moderation_retry_queue")
        .select("pending_photo_paths")
        .eq("ad_id", ad.id)
        .maybeSingle();
      if (queueError) throw new HttpError(500, "Não foi possível carregar as fotos temporárias do anúncio.");

      const regularPaths = [...new Set([...(ad.image_urls || []), ...(ad.image_url ? [ad.image_url] : [])])]
        .map((url: string) => ownedPhotoPath(url, userId, supabaseUrl))
        .filter((path: string | null): path is string => Boolean(path));
      const pendingPaths = queueEntry?.pending_photo_paths || [];
      if (pendingPaths.some((path: unknown) =>
        typeof path !== "string" || !path.startsWith(`${userId}/`) || path.split("/").includes("..")
      )) {
        throw new HttpError(409, "Não foi possível validar as fotos temporárias do anúncio.");
      }

      const { data: deletedAd, error: deleteError } = await adminClient
        .from("ads")
        .delete()
        .eq("id", ad.id)
        .eq("user_id", userId)
        .select("id")
        .maybeSingle();
      if (deleteError) throw new HttpError(500, "Não foi possível excluir o anúncio.");
      if (!deletedAd) throw new HttpError(404, "O anúncio não existe ou não pertence à sua conta.");

      await removeStorageFiles(adminClient, PHOTO_BUCKET, regularPaths);
      await removeStorageFiles(adminClient, PENDING_PHOTO_BUCKET, pendingPaths);
      return jsonResponse({ deleted: true });
    }

    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > MAX_REQUEST_SIZE) throw new HttpError(413, "O envio excede o limite permitido.");

    const { data: profile, error: profileError } = await adminClient
      .from("user_profiles")
      .select("is_blocked")
      .eq("user_id", userId)
      .maybeSingle();
    if (profileError) throw new HttpError(503, "Não foi possível verificar o status da loja.");
    if (profile?.is_blocked) throw new HttpError(403, "Esta loja está bloqueada e não pode publicar anúncios.");

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new HttpError(400, "O formulário do anúncio está inválido.");
    }
    const rawAd = form.get("ad");
    if (typeof rawAd !== "string") throw new HttpError(400, "Os dados do anúncio não foram enviados.");

    let submitted: Record<string, unknown>;
    try {
      submitted = JSON.parse(rawAd);
    } catch {
      throw new HttpError(400, "Os dados do anúncio estão em formato inválido.");
    }

    const title = typeof submitted.title === "string" ? submitted.title.trim() : "";
    const category = typeof submitted.category === "string" ? submitted.category.trim() : "";
    const description = typeof submitted.description === "string" ? submitted.description.trim() : "";
    const location = typeof submitted.location === "string" ? submitted.location.trim() : "";
    const seller = typeof submitted.seller === "string" ? submitted.seller.trim() : "";
    const phone = typeof submitted.phone === "string" ? submitted.phone.trim() : "";
    const price = Number(submitted.price);
    const adId = submitted.id == null || submitted.id === "" ? null : String(submitted.id);

    if (!title || title.length > 80) throw new HttpError(400, "O título deve ter até 80 caracteres.");
    if (!category || category.length > 100) throw new HttpError(400, "A categoria do anúncio é inválida.");
    if (!description || description.length > 5000) throw new HttpError(400, "A descrição deve ter até 5000 caracteres.");
    if (!location || location.length > 120) throw new HttpError(400, "A localidade do anúncio é inválida.");
    if (!seller || seller.length > 100) throw new HttpError(400, "Informe um nome válido para o anúncio.");
    if (!phone || phone.length > 30) throw new HttpError(400, "Informe um telefone válido para o anúncio.");
    if (!Number.isFinite(price) || price < 0 || price > 9999999999.99) throw new HttpError(400, "O preço informado é inválido.");
    if (adId && !UUID_PATTERN.test(adId)) throw new HttpError(400, "O identificador do anúncio é inválido.");

    const keptImageUrls = submitted.kept_image_urls;
    if (!Array.isArray(keptImageUrls) || keptImageUrls.some((url) => typeof url !== "string")) {
      throw new HttpError(400, "A lista de fotos mantidas é inválida.");
    }

    let existingImages: string[] = [];
    if (adId) {
      const { data: existingAd, error: existingError } = await adminClient
        .from("ads")
        .select("id,user_id,image_urls,image_url")
        .eq("id", adId)
        .eq("user_id", userId)
        .maybeSingle();
      if (existingError) throw new HttpError(500, "Não foi possível localizar o anúncio para edição.");
      if (!existingAd) throw new HttpError(404, "Esse anúncio não pertence à sua conta.");
      existingImages = existingAd.image_urls?.length
        ? existingAd.image_urls.filter(Boolean)
        : existingAd.image_url ? [existingAd.image_url] : [];
      if (keptImageUrls.some((url: string) => !existingImages.includes(url))) {
        throw new HttpError(403, "Uma das fotos não pertence a este anúncio.");
      }
    } else if (keptImageUrls.length) {
      throw new HttpError(400, "Um anúncio novo não pode reutilizar fotos de outro anúncio.");
    }

    const newFiles: File[] = [];
    for (const value of form.getAll("images")) {
      if (!(value instanceof File) || value.size === 0) throw new HttpError(422, "Uma das fotos está vazia ou inválida.");
      if (!ALLOWED_MIME_TYPES.has(value.type)) throw new HttpError(422, "Use somente fotos JPEG, PNG, WEBP ou GIF.");
      if (value.size > MAX_PHOTO_SIZE) throw new HttpError(422, "Cada foto deve ter no máximo 5 MB.");
      newFiles.push(value);
    }
    if (keptImageUrls.length + newFiles.length > MAX_PHOTOS) {
      throw new HttpError(422, "Cada anúncio pode ter no máximo 3 fotos.");
    }

    if (!adId) {
      const { data: planData, error: planError } = await adminClient
        .from("account_plans")
        .select("ad_limit")
        .eq("user_id", userId)
        .maybeSingle();
      if (planError) throw new HttpError(503, "Não foi possível verificar o limite da conta.");
      const requestedLimit = Number(planData?.ad_limit);
      const maxAds = [0, 50, 150].includes(requestedLimit) ? requestedLimit : 50;
      const { count, error: countError } = await adminClient
        .from("ads")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId);
      if (countError) throw new HttpError(500, "Não foi possível verificar quantos anúncios sua conta possui.");
      if (maxAds > 0 && (count || 0) >= maxAds) {
        throw new HttpError(403, `Esta conta atingiu o limite de ${maxAds} anúncios definido pelo administrador.`, "account_limit_reached");
      }
    }

    const imageUrls = [...keptImageUrls] as string[];
    for (const file of newFiles) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!hasValidImageSignature(bytes, file.type)) {
        throw new HttpError(422, "O conteúdo de uma foto não corresponde ao formato declarado.");
      }
      const path = `${userId}/${crypto.randomUUID()}.${imageExtension(file.type)}`;
      const { error: uploadError } = await adminClient.storage.from(PHOTO_BUCKET).upload(path, bytes, {
        contentType: file.type,
        cacheControl: "31536000",
        upsert: false,
      });
      if (uploadError) throw new HttpError(500, "Não foi possível salvar uma foto do anúncio.");
      uploadedPaths.push(path);
      const { data: publicUrl } = adminClient.storage.from(PHOTO_BUCKET).getPublicUrl(path);
      imageUrls.push(publicUrl.publicUrl);
    }

    const row = {
      title,
      category,
      price,
      description,
      location,
      seller,
      phone,
      image_url: imageUrls[0] || null,
      image_urls: imageUrls,
      user_id: userId,
      moderation_status: "approved",
      moderation_reason: null,
      moderated_at: null,
      moderation_job_id: null,
    };

    const saveResult = adId
      ? await adminClient.from("ads").update(row).eq("id", adId).eq("user_id", userId).select("*").maybeSingle()
      : await adminClient.from("ads").insert(row).select("*").single();
    if (saveResult.error || !saveResult.data) {
      const limitError = saveResult.error?.message.match(/AD_ACCOUNT_LIMIT:(50|150)/);
      if (limitError) {
        const adLimit = Number(limitError[1]);
        throw new HttpError(403, `Esta conta atingiu o limite de ${adLimit} anúncios definido pelo administrador.`, "account_limit_reached");
      }
      console.error("Falha ao salvar anúncio:", saveResult.error?.message || "registro não encontrado");
      throw new HttpError(500, "Não foi possível publicar o anúncio.");
    }

    uploadedPaths = [];
    return jsonResponse({ ad: saveResult.data });
  } catch (error) {
    if (adminClient && uploadedPaths.length) {
      const { error: cleanupError } = await adminClient.storage.from(PHOTO_BUCKET).remove(uploadedPaths);
      if (cleanupError) console.error("Falha ao limpar fotos após erro de publicação:", cleanupError.message);
    }
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : "Não foi possível publicar o anúncio.";
    console.error("Falha na publicação do anúncio:", error);
    return jsonResponse(
      error instanceof HttpError && error.code ? { error: message, code: error.code } : { error: message },
      status,
    );
  }
});
