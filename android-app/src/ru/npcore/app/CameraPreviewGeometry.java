package ru.npcore.app;

final class CameraPreviewGeometry {
    private CameraPreviewGeometry() {}

    static int previewRotation(int sensor,int display,boolean front) {
        return front?Math.floorMod(-sensor-display,360):Math.floorMod(sensor-display,360);
    }

    static int recordingRotation(int sensor,int display,boolean front) {
        return front?Math.floorMod(sensor+display,360):Math.floorMod(sensor-display,360);
    }

    static boolean sameRatio(int aWidth,int aHeight,int bWidth,int bHeight) {
        if(aWidth<=0||aHeight<=0||bWidth<=0||bHeight<=0)return false;
        long left=(long)aWidth*bHeight,right=(long)bWidth*aHeight;
        return Math.abs(left-right)<=Math.max(left,right)/100;
    }

    static int[] fit(int maxWidth,int maxHeight,int frameWidth,int frameHeight,int rotation) {
        if(maxWidth<=0||maxHeight<=0)return new int[]{Math.max(0,maxWidth),Math.max(0,maxHeight)};
        if(frameWidth<=0||frameHeight<=0)return new int[]{maxWidth,maxHeight};
        if(Math.floorMod(rotation,180)==90){
            int tmp=frameWidth;frameWidth=frameHeight;frameHeight=tmp;
        }
        if((long)maxWidth*frameHeight<=(long)maxHeight*frameWidth){
            int height=(int)Math.round((double)maxWidth*frameHeight/frameWidth);
            return new int[]{maxWidth,Math.max(1,Math.min(maxHeight,height))};
        }
        int width=(int)Math.round((double)maxHeight*frameWidth/frameHeight);
        return new int[]{Math.max(1,Math.min(maxWidth,width)),maxHeight};
    }
}
