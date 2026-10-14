package ru.npcore.widget;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;

final class Previews {
    static Bitmap decode(String value) {
        if (value == null || value.isEmpty() || value.length() > 20000) return null;
        try {
            byte[] bytes = Base64.decode(value, Base64.DEFAULT);
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (bounds.outWidth < 1 || bounds.outHeight < 1 || bounds.outWidth > 160 || bounds.outHeight > 120) return null;
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        } catch (IllegalArgumentException error) { return null; }
    }
}
