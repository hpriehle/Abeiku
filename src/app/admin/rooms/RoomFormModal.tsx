"use client";

import { useState, useRef } from "react";
import { COMMON_AMENITIES, BED_TYPES } from "@/lib/constants";
import type { HotelRoom, RoomType } from "@/lib/db";
import { apiRequest } from "@/lib/admin/api-client";
import { basePriceTier, parsePrice, withBasePrice } from "@/lib/rooms/pricing";
import { ErrorNotice } from "../useAdminAction";

interface RoomFormModalProps {
  room?: HotelRoom | null;
  currency: string;
  ownSite: string | null;
  groups: HotelRoom[]; // available group-type rooms for assignment
  onClose: () => void;
  onSaved: () => void;
}

function ImageUploadArea({
  label,
  images,
  roomId,
  onUploaded,
  onRemoved,
  multiple,
}: {
  label: string;
  images: string[];
  roomId: string;
  onUploaded: (url: string, path: string) => void;
  onRemoved: (url: string) => void;
  multiple?: boolean;
}) {
  const [uploadError, setUploadError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  async function handleFiles(files: FileList) {
    if (uploading) return;
    setUploading(true);
    setUploadError(null);
    const failed: string[] = [];
    for (const file of Array.from(files)) {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("roomId", roomId);
      const r = await apiRequest<{ url: string; path: string }>("/api/admin/rooms/upload", { method: "POST", body: formData });
      if (r.ok) onUploaded(r.data.url, r.data.path);
      else failed.push(`${file.name}: ${r.error}`);
    }
    if (failed.length) {
      setUploadError(
        `${failed.length === 1 ? "1 image" : `${failed.length} images`} could not be uploaded. ${failed.join(" ")}`
      );
    }
    setUploading(false);
  }

  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-2">{label}</label>

      {/* Existing images */}
      {images.length > 0 && (
        <div className={`grid gap-2 mb-2 ${multiple ? "grid-cols-3" : "grid-cols-1"}`}>
          {images.map((url) => (
            <div key={url} className="relative group rounded-lg overflow-hidden border border-gray-200">
              <img src={url} alt="" className="w-full h-32 object-cover" />
              <button
                type="button"
                onClick={() => onRemoved(url)}
                className="absolute top-1 right-1 w-6 h-6 bg-red-500 text-white rounded-full text-xs flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
              >
                X
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Upload area */}
      {(multiple || images.length === 0) && (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={uploading}
          className="w-full border-2 border-dashed border-gray-300 rounded-lg p-4 text-center text-sm text-gray-500 hover:border-[#2D4A3E] hover:text-[#2D4A3E] transition-colors disabled:opacity-50"
        >
          {uploading ? "Uploading..." : multiple ? "Click to add images" : "Click to upload image"}
        </button>
      )}

      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple={multiple}
        className="hidden"
        onChange={(e) => e.target.files && handleFiles(e.target.files)}
      />
      <ErrorNotice message={uploadError} onDismiss={() => setUploadError(null)} className="mt-2" />
    </div>
  );
}

export function RoomFormModal({ room, currency, ownSite, groups, onClose, onSaved }: RoomFormModalProps) {
  const isEdit = !!room;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [form, setForm] = useState({
    name: room?.name || "",
    bed_type: room?.bed_type || "Queen",
    occupancy: room?.occupancy || 2,
    size: room?.size || "",
    total_rooms: room?.total_rooms || 1,
    amenities: room?.amenities || [],
    description: room?.description || "",
    tagline: room?.tagline || "",
    price: basePriceTier(room?.pricing_tiers)?.price ? String(basePriceTier(room?.pricing_tiers)?.price) : "",
    room_type: (room?.room_type || "standard") as RoomType,
    group_id: room?.group_id || "",
  });

  // Track images separately — hero is a single URL, gallery is an array
  const [heroImage, setHeroImage] = useState<string>(room?.images?.hero || "");
  const [galleryImages, setGalleryImages] = useState<string[]>(room?.images?.gallery || []);
  // Track storage paths for deletion
  const [imagePaths, setImagePaths] = useState<Record<string, string>>({});

  function toggleAmenity(amenity: string) {
    setForm((prev) => ({
      ...prev,
      amenities: prev.amenities.includes(amenity)
        ? prev.amenities.filter((a) => a !== amenity)
        : [...prev.amenities, amenity],
    }));
  }

  async function removeImage(url: string, isHero: boolean) {
    // Remove from storage if we have the path
    const path = imagePaths[url];
    if (path) {
      try {
        await fetch("/api/admin/rooms/upload", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path }),
        });
      } catch {
        // Continue even if storage delete fails
      }
    }

    if (isHero) {
      setHeroImage("");
    } else {
      setGalleryImages((prev) => prev.filter((u) => u !== url));
    }

    // If editing, save immediately so the DB stays in sync
    if (isEdit) {
      const newImages = {
        hero: isHero ? undefined : (heroImage || undefined),
        gallery: isHero ? galleryImages : galleryImages.filter((u) => u !== url),
      };
      if (!newImages.gallery.length) delete (newImages as Record<string, unknown>).gallery;
      const r = await apiRequest(`/api/admin/rooms/${room.id}`, {
        method: "PUT",
        json: { images: newImages },
        fallbackError: "We couldn't remove the image from this room. Press Save to try again.",
      });
      if (!r.ok) setError(r.error);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return; // no double submit
    setError("");
    const price = parsePrice(form.price);
    if (price === null) {
      setError("Enter a price per night greater than 0.");
      return;
    }
    if (!form.name.trim()) {
      setError("Enter a room name.");
      return;
    }
    setLoading(true);

    try {
      const url = isEdit ? `/api/admin/rooms/${room.id}` : "/api/admin/rooms";
      const method = isEdit ? "PUT" : "POST";

      const images: { hero?: string; gallery?: string[] } = {};
      if (heroImage) images.hero = heroImage;
      if (galleryImages.length > 0) images.gallery = galleryImages;

      const body = isEdit
        ? {
            name: form.name,
            bed_type: form.room_type === "group" ? null : form.bed_type,
            occupancy: form.occupancy,
            size: form.size || null,
            total_rooms: form.room_type === "individual" ? 1 : form.total_rooms,
            amenities: form.amenities,
            description: form.description || null,
            tagline: form.tagline || null,
            // Keep multi-room tiers; only the single-room price is edited here (audit B6).
            pricing_tiers: withBasePrice(room.pricing_tiers, price, form.room_type),
            room_type: form.room_type,
            group_id: form.room_type === "individual" ? (form.group_id || null) : null,
            images,
          }
        : {
            ...form,
            price,
            room_type: form.room_type,
            group_id: form.room_type === "individual" ? (form.group_id || null) : null,
            images,
          };

      const r = await apiRequest(url, {
        method,
        json: body,
        fallbackError: isEdit
          ? "We couldn't save your changes to this room. Please try again."
          : "We couldn't add this room. Please try again.",
      });
      if (!r.ok) {
        setError(r.error);
        return;
      }

      onSaved();
    } finally {
      setLoading(false);
    }
  }

  const otherTiers = (room?.pricing_tiers ?? []).filter((t) => t !== basePriceTier(room?.pricing_tiers));
  const isGroup = form.room_type === "group";
  const isIndividual = form.room_type === "individual";

  // For new rooms, we need a temporary ID for uploads; use existing room ID when editing
  const uploadRoomId = room?.id || "new";

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
        <div className="p-4 sm:p-6 border-b border-gray-200">
          <h3 className="text-lg font-semibold text-gray-900">
            {isEdit ? "Edit Room" : "Add Room"}
          </h3>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-5">
          {/* Room Type Selector */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Room Type</label>
            <div className="flex gap-2">
              {([
                { value: "standard", label: "Standard", desc: "Room type with inventory count" },
                { value: "group", label: "Group", desc: "Whole-unit listing (e.g. Entire House)" },
                { value: "individual", label: "Individual", desc: "Specific room within a group" },
              ] as const).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, room_type: opt.value }))}
                  className={`flex-1 px-3 py-2.5 rounded-lg border text-sm font-medium transition-colors ${
                    form.room_type === opt.value
                      ? "border-[#2D4A3E] bg-[#2D4A3E]/5 text-[#2D4A3E]"
                      : "border-gray-200 text-gray-600 hover:border-gray-300"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-gray-500 mt-1">
              {form.room_type === "standard" && "Classic room type with count-based inventory (e.g. Standard Room x 10)"}
              {form.room_type === "group" && "A whole-unit listing that bundles individual rooms (e.g. Entire House)"}
              {form.room_type === "individual" && "A specific room within a group (e.g. Queen Room 1 in Aracuya House)"}
            </p>
          </div>

          {/* Group Assignment (only for individual rooms) */}
          {isIndividual && (
            <div>
              <label htmlFor="roomformmo-belongs-to-group" className="admin-label">Belongs to Group</label>
              <select
                id="roomformmo-belongs-to-group"
                value={form.group_id}
                onChange={(e) => setForm((f) => ({ ...f, group_id: e.target.value }))}
                className="admin-input"
              >
                <option value="">None (standalone)</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="roomformmo-room-name" className="admin-label">Room Name</label>
              <input
                id="roomformmo-room-name"
                type="text"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder={isGroup ? "Aracuya House" : "Queen Room 1"}
                required
                className="admin-input"
              />
            </div>
            {!isGroup && (
              <div>
                <label htmlFor="roomformmo-bed-type" className="admin-label">Bed Type</label>
                <select
                  id="roomformmo-bed-type"
                  value={form.bed_type}
                  onChange={(e) => setForm((f) => ({ ...f, bed_type: e.target.value }))}
                  className="admin-input"
                >
                  {BED_TYPES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className={`grid gap-4 ${isIndividual ? "grid-cols-2" : "grid-cols-3"}`}>
            <div>
              <label htmlFor="roomformmo-max-occupancy" className="admin-label">Max Occupancy</label>
              <input
                id="roomformmo-max-occupancy"
                type="number"
                min={1}
                value={form.occupancy}
                onChange={(e) => setForm((f) => ({ ...f, occupancy: Number(e.target.value) }))}
                className="admin-input"
              />
            </div>
            <div>
              <label htmlFor="roomformmo-size" className="admin-label">Size</label>
              <input
                id="roomformmo-size"
                type="text"
                value={form.size}
                onChange={(e) => setForm((f) => ({ ...f, size: e.target.value }))}
                placeholder="45 m2"
                className="admin-input"
              />
            </div>
            {/* Hide "Rooms of This Type" for individual rooms (always 1) */}
            {!isIndividual && (
              <div>
                <label htmlFor="roomformmo-units" className="admin-label">
                  {isGroup ? "Units Available" : "Rooms of This Type"}
                </label>
                <input
                  id="roomformmo-units"
                  type="number"
                  min={1}
                  value={isGroup ? 1 : form.total_rooms}
                  onChange={(e) => setForm((f) => ({ ...f, total_rooms: Number(e.target.value) }))}
                  disabled={isGroup}
                  className="admin-input"
                />
              </div>
            )}
          </div>

          <div>
            <label htmlFor="roomformmo-price" className="admin-label">
              {otherTiers.length > 0 ? `${basePriceTier(room?.pricing_tiers)?.label}: ` : ""}Price per Night ({currency})
            </label>
            <input
              id="roomformmo-price"
              type="number"
              min={0}
              step="0.01"
              value={form.price}
              onChange={(e) => setForm((f) => ({ ...f, price: e.target.value }))}
              required
              className="admin-input"
            />
            {otherTiers.length > 0 && (
              <p className="admin-hint">
                Stays the same: {otherTiers.map((t) => `${t.label} ${currency} ${t.price.toLocaleString("en-US")}`).join(", ")}
              </p>
            )}
            {ownSite && <p className="admin-hint">This does not change the price on {ownSite}.</p>}
          </div>

          <div>
            <label htmlFor="roomformmo-tagline" className="admin-label">Tagline</label>
            <input
              id="roomformmo-tagline"
              type="text"
              value={form.tagline}
              onChange={(e) => setForm((f) => ({ ...f, tagline: e.target.value }))}
              placeholder="Where comfort meets luxury"
              className="admin-input"
            />
          </div>

          <div>
            <label htmlFor="roomformmo-description" className="admin-label">Description</label>
            <textarea
              id="roomformmo-description"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="A brief description of the room..."
              rows={3}
              className="admin-input resize-none"
            />
          </div>

          {/* Images */}
          <div className="space-y-4 border-t border-gray-100 pt-5">
            <ImageUploadArea
              label="Hero Image"
              images={heroImage ? [heroImage] : []}
              roomId={uploadRoomId}
              onUploaded={(url, path) => {
                setHeroImage(url);
                setImagePaths((p) => ({ ...p, [url]: path }));
              }}
              onRemoved={(url) => removeImage(url, true)}
            />
            <ImageUploadArea
              label="Gallery Images"
              images={galleryImages}
              roomId={uploadRoomId}
              multiple
              onUploaded={(url, path) => {
                setGalleryImages((prev) => [...prev, url]);
                setImagePaths((p) => ({ ...p, [url]: path }));
              }}
              onRemoved={(url) => removeImage(url, false)}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Amenities</label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {COMMON_AMENITIES.map((amenity) => (
                <label key={amenity} className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.amenities.includes(amenity)}
                    onChange={() => toggleAmenity(amenity)}
                    className="rounded border-[#868e9c] text-[#2D4A3E] focus:ring-[#2D4A3E]"
                  />
                  {amenity}
                </label>
              ))}
            </div>
          </div>

          <ErrorNotice message={error} onDismiss={() => setError("")} />

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="admin-btn-secondary flex-1"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="admin-btn-primary flex-1"
            >
              {loading ? "Saving..." : isEdit ? "Save Changes" : "Add Room"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
