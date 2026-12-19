package org.hexybot.checkoutpilot;

import android.app.Activity;
import android.os.Bundle;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class Checkout extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout screen = new LinearLayout(this);
        screen.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        screen.setPadding(padding, padding, padding, padding);

        TextView heading = new TextView(this);
        heading.setText("Checkout");
        heading.setTextSize(28);
        screen.addView(heading);

        TextView details = new TextView(this);
        details.setText("Demo order • $24.00");
        details.setTextSize(18);
        screen.addView(details);

        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText("Place order");
        button.setOnClickListener(view -> {
            details.setText("Order confirmed");
            button.setVisibility(Button.GONE);
        });
        screen.addView(button);
        setContentView(screen);
    }
}
