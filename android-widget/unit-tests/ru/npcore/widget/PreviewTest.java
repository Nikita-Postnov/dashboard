package ru.npcore.widget;

import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Bitmap;
import android.util.Base64;
import android.view.View;
import android.widget.ImageView;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;
import java.io.ByteArrayOutputStream;
import java.lang.reflect.Field;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class PreviewTest {
    private String image(int width,int height) {
        Bitmap bitmap=Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888);
        ByteArrayOutputStream out=new ByteArrayOutputStream();bitmap.compress(Bitmap.CompressFormat.PNG,100,out);bitmap.recycle();
        return Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP);
    }
    @Test public void decodeBoundsAndMalformedImages() {
        Bitmap bitmap=Previews.decode(image(40,30));assertNotNull(bitmap);assertEquals(40,bitmap.getWidth());assertEquals(30,bitmap.getHeight());
        assertNull(Previews.decode(image(161,120)));assertNull(Previews.decode("not an image"));assertNull(Previews.decode(""));
    }
    @Test public void actualRowsInflateAndResetRecycledImage() throws Exception {
        Rows service=Robolectric.buildService(Rows.class).create().get();
        RemoteViewsService.RemoteViewsFactory factory=service.onGetViewFactory(new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID,1));
        Field items=factory.getClass().getDeclaredField("items");items.setAccessible(true);
        items.set(factory,new JSONArray().put(new JSONObject().put("id",1).put("version",1).put("text","Фото пункта").put("image_preview",image(120,90))));
        RemoteViews row=factory.getViewAt(0);View root=row.apply(RuntimeEnvironment.getApplication(),null);ImageView preview=root.findViewById(R.id.image_preview);
        assertEquals(View.VISIBLE,preview.getVisibility());assertNotNull(preview.getDrawable());
        root.measure(View.MeasureSpec.makeMeasureSpec(180,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(0,View.MeasureSpec.UNSPECIFIED));root.layout(0,0,root.getMeasuredWidth(),root.getMeasuredHeight());
        assertTrue(preview.getMeasuredWidth()<=((View)preview.getParent()).getMeasuredWidth());
        items.set(factory,new JSONArray().put(new JSONObject().put("id",2).put("version",1).put("text","Без картинки")));
        factory.getViewAt(0).reapply(RuntimeEnvironment.getApplication(),root);assertEquals(View.GONE,preview.getVisibility());assertTrue(preview.getDrawable()==null || ((android.graphics.drawable.BitmapDrawable)preview.getDrawable()).getBitmap()==null);
    }
}
