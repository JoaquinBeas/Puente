package io.github.joaquinbeas.puente;

import android.os.Bundle;
import android.view.WindowManager;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NetAddrsPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // La pantalla no se apaga mientras controlas el ordenador.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
}
